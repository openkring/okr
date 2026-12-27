/**
 * Creates contract templates for the document wizard (spec 1.246) from files. The texts are private: they lie in the app of
 * the tenant, `apps/<tenant>-app/scripts/templates`, with one small script there that calls `seedContractTemplates`.
 *
 * Per template: `<id>.hbs` (text) and `<id>.fields.json` (form fields); `contract.css` is shared by the templates of a tenant.
 * Every template is checked first with the code of the template editor. One finding, and nothing is written for any of them.
 *
 * Only DRAFTS are created: a person reads, corrects and publishes them in the template editor. A template that exists is never
 * touched, because from then on its text lives in the editor.
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const rootRequire = createRequire(join(ROOT, 'package.json'));

let appCode;
/** The code of the app, compiled from the sources so that it is never older than they are. */
export function loadAppCode() {
  if (appCode) return appCode;
  const out = rootRequire('esbuild').buildSync({
    stdin: {
      contents: [
        "export { checkTemplateFields } from './libs/content/pdf-template/util/src/lib/template-fields.util';",
        "export { checkAnswers, exampleAnswers } from './libs/content/pdf-template/util/src/lib/template-answers.util';",
        "export { previewPayload } from './libs/content/pdf-template/util/src/lib/template-editor.util';",
        "export { RESERVED_FIELD_KEYS } from './libs/content/pdf-template/util/src/lib/template-fields.util';",
        "export { getTemplateIndex } from './libs/content/pdf-template/util/src/lib/pdf-template.util';",
        "export { fieldConfigValidations } from '@okr/forms-util';",
        "export { CONTRACT_TYPES, TemplateModel, TemplateVersionModel } from '@okr/shared-models';",
      ].join('\n'),
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', write: false, logLevel: 'silent',
    tsconfig: join(ROOT, 'tsconfig.base.json'), packages: 'external',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, rootRequire);
  return (appCode = mod.exports);
}

/** Reads the files of one template. */
export function readTemplate(dir, { id, ...rest }) {
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  return { id, ...rest, html: read(`${id}.hbs`), css: read('contract.css'), fields: JSON.parse(read(`${id}.fields.json`)) };
}

/** What is wrong with a template, in words; empty when it can be created. */
export function checkContractTemplate({ id, name, contractType, html, fields }) {
  const app = loadAppCode();
  const findings = [];
  if (!/^[a-z0-9-]+$/.test(id ?? '')) findings.push(`id «${id}» is not valid`);
  if (!name?.trim()) findings.push('name is missing');
  if (!app.CONTRACT_TYPES.includes(contractType)) findings.push(`unknown contract type «${contractType}»`);
  if (!Array.isArray(fields) || fields.length === 0) return [...findings, 'no form fields'];

  for (const part of ['id', 'key']) {
    const seen = fields.map((field) => field[part]);
    seen.filter((value, i) => seen.indexOf(value) !== i).forEach((value) => findings.push(`${part} «${value}» is used twice`));
  }
  fields.forEach((field, i) => {
    if (field.order !== i) findings.push(`field «${field.key}»: order is ${field.order}, expected ${i}`);
    const errors = app.fieldConfigValidations(field, undefined, [], app.RESERVED_FIELD_KEYS).getErrors();
    for (const [setting, messages] of Object.entries(errors)) findings.push(`field «${field.key}»: ${setting} ${messages.join(', ')}`);
    for (const { fieldId } of field.visibleIf?.conditions ?? []) {
      if (!fields.slice(0, i).some((other) => other.id === fieldId)) findings.push(`field «${field.key}»: condition on «${fieldId}», which is no earlier field`);
    }
  });
  for (const finding of app.checkTemplateFields({ html, fields }, rootRequire('handlebars').parse)) {
    findings.push(`text: ${finding.kind} ${finding.name ?? ''} ${finding.message ?? ''}`.trim());
  }
  const { invalidKeys } = app.checkAnswers(fields, app.exampleAnswers(fields), '20270101');
  if (invalidKeys.length > 0) findings.push(`example answers do not fit: ${invalidKeys.join(', ')}`);
  return findings;
}

/** The two documents of a new template: the template and its first draft. */
export function templateDocs(tenantId, { name, description, contractType, html, css, fields }, today) {
  const { TemplateModel, TemplateVersionModel, getTemplateIndex } = loadAppCode();
  const created = { createdAt: today, createdBy: 'script' };
  const model = Object.assign(new TemplateModel(tenantId), {
    name, description, category: 'contract', contractType, draftVersion: 1, ...created, updatedAt: today, updatedBy: 'script',
  });
  model.index = getTemplateIndex(model);
  const { okey: _template, ...template } = model;
  const { okey: _version, ...version } = Object.assign(new TemplateVersionModel(), { html, css, fields, ...created });
  return { template, version };
}

/**
 * Checks and creates the templates. `db` is only for tests. Returns false when a finding kept the templates from being created.
 * An existing document is reported and left alone, also when it belongs to another tenant.
 */
export async function seedContractTemplates({ tenantId, dir, templates, apply = false, db, log = console.log }) {
  log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');
  const sources = templates.map((entry) => readTemplate(dir, entry));
  let count = 0;
  for (const source of sources) {
    const findings = checkContractTemplate(source);
    findings.forEach((finding) => log(`[FINDING] ${source.id} — ${finding}`));
    count += findings.length;
  }
  if (count > 0) {
    log(`\n${count} findings: nothing was written.`);
    return false;
  }

  const store = db ?? await openFirestore();
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  for (const source of sources) {
    const ref = store.collection('templates').doc(source.id);
    const { template, version } = templateDocs(tenantId, source, today);
    const isNew = await store.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) return false;
      if (apply) {
        tx.create(ref, template);
        tx.create(ref.collection('versions').doc('1'), version);
      }
      return true;
    });
    log(isNew
      ? `[${apply ? 'CREATED' : 'CREATE'}] templates/${source.id} — ${apply ? 'created' : 'would create'} template ${source.id}, 1 draft version, ${source.fields.length} fields, 0 findings`
      : `[SKIP] templates/${source.id} — exists already, nothing changed`);
  }
  if (apply) log('\nThe templates are drafts: read, correct and publish them in the template editor.');
  return true;
}

async function openFirestore() {
  const { getApps, initializeApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  return getFirestore();
}

/** `--apply` or nothing; anything else is a typing error, not a dry run. */
export function parseApply(args) {
  const unknown = args.filter((arg) => arg !== '--apply');
  if (unknown.length > 0) throw new Error(`unknown argument: ${unknown.join(' ')}`);
  return args.includes('--apply');
}
