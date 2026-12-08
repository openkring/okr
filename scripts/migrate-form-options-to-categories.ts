/**
 * MIGRATION (spec 1.204 §6, Phase B) — moves the choice fields of the live form definitions from their own `options` to a
 * source of values: an existing category list, the country field, or (only when nothing fits) a new tenant list built from
 * the field's own options. Rewrites the conditions on those fields and the page sections' fixed answers (`fixedValues`), and
 * lists the `applications` whose stored answer still holds an old value.
 *
 * Modes:
 *   (default)          dry run, READ ONLY: prints a table per form; writes nothing.
 *   --apply            creates the missing lists first, then rewrites the definitions and the sections' fixed answers, each in
 *                      a transaction that re-reads the document (a second run changes nothing).
 *   --apply-answers    rewrites the old values in the listed `applications` (only after the owner has looked at the list).
 *   --backup=<dir>     where the touched documents are saved before the first write (default tmp/migrate-form-options,
 *                      git-ignored; checked before anything is written).
 *
 * Usage (bundled first: the repo runs .ts scripts as ESM, where extension-less imports fail):
 *   pnpm exec esbuild scripts/migrate-form-options-to-categories.ts --bundle --platform=node --packages=external \
 *     --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/migrate-form-options-to-categories.cjs
 *   node dist/scripts/migrate-form-options-to-categories.cjs                  # dry run
 *   node dist/scripts/migrate-form-options-to-categories.cjs --apply
 *   node dist/scripts/migrate-form-options-to-categories.cjs --apply-answers
 *
 * Tests: scripts/migrate-form-options-to-categories.logic.test.ts (bundled and run with node --test, see its header).
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import {
  CategoryCollection, FormDefinitionCollection, type CategoryListModel, type FormDefinitionModel, type FormSectionConfig, type TypedProperty,
} from '@okr/shared-models';
import {
  changesValues, describePlan, isOptionsField, planFieldMigration, rewriteDefinition, rewriteFixedValues, type FieldPlan,
} from './migrate-form-options-to-categories.logic';
import { assertPrivate } from './migrate-article-blocks.private';

const PROJECT_ID = 'bkaiser-org';
const SECTIONS = 'sections';
const APPLICATIONS = 'applications';

interface FormPlan {
  id: string;
  def: FormDefinitionModel;
  tenant: string;
  plans: Record<string, FieldPlan>;
}
interface SectionChange { id: string; formId: string; key: string; from: string; to: string }
interface SectionUnknown { id: string; formId: string; key: string; value: string }
interface AnswerChange { id: string; formId: string; key: string; where: 'property' | 'top-level'; from: string; to: string }

function parseArgs(argv: string[]): { apply: boolean; applyAnswers: boolean; backup: string } {
  const known = ['--apply', '--apply-answers'];
  let backup = 'tmp/migrate-form-options';
  for (const a of argv) {
    if (a.startsWith('--backup=')) backup = a.slice('--backup='.length);
    else if (!known.includes(a)) throw new Error(`unknown argument ${a}`);
  }
  return { apply: argv.includes('--apply'), applyAnswers: argv.includes('--apply-answers'), backup };
}

function withId<T>(snap: DocumentSnapshot): T {
  return { ...(snap.data() as object), okey: snap.id } as T;
}

/** The definition a section of a given tenant and formKey shows: the open one first (as getFormDefinition). */
function formOfSection(forms: FormPlan[], formKey: string, tenants: string[]): FormPlan | undefined {
  const candidates = forms.filter((f) => f.def.formKey === formKey && (f.def.tenants ?? []).some((t) => tenants.includes(t)));
  return candidates.find((f) => !f.def.isArchived) ?? candidates[0];
}

function newListsOf(forms: FormPlan[]): Map<string, { name: string; tenants: string[]; items: string[] }> {
  const lists = new Map<string, { name: string; tenants: string[]; items: string[] }>();
  for (const form of forms) {
    for (const [fieldId, plan] of Object.entries(form.plans)) {
      if (plan.kind !== 'new') continue;
      const id = `${form.tenant}/${plan.list.name}`;
      const known = lists.get(id);
      if (known && known.items.join('\u0000') !== plan.list.items.join('\u0000')) {
        form.plans[fieldId] = { kind: 'skip', reason: `list ${plan.list.name} is planned with other items by another form` };
      } else if (!known) {
        lists.set(id, { name: plan.list.name, tenants: [...form.def.tenants], items: plan.list.items });
      }
    }
  }
  return lists;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
  const db = getFirestore();

  const [defSnap, catSnap, secSnap] = await Promise.all([
    db.collection(FormDefinitionCollection).get(),
    db.collection(CategoryCollection).get(),
    db.collection(SECTIONS).where('type', '==', 'form').get(),
  ]);
  const categories = catSnap.docs.map((d) => withId<CategoryListModel>(d));

  // 1. plans per form
  const forms: FormPlan[] = defSnap.docs.map((d) => {
    const def = withId<FormDefinitionModel>(d);
    const tenant = def.tenants?.[0] ?? '';
    const plans: Record<string, FieldPlan> = {};
    for (const field of def.fields ?? []) if (isOptionsField(field)) plans[field.id] = planFieldMigration(field, tenant, categories);
    return { id: d.id, def, tenant, plans };
  });
  const newLists = newListsOf(forms);

  // 2. the sections' fixed answers
  const sectionChanges: SectionChange[] = [];
  const sectionUnknown: SectionUnknown[] = [];
  const sectionFixed = new Map<string, { formId: string; fixed: Record<string, string> }>();
  for (const s of secSnap.docs) {
    const props = (s.data()['properties'] ?? {}) as FormSectionConfig;
    const fixed = props.fixedValues;
    if (!fixed || Object.keys(fixed).length === 0) continue;
    const form = formOfSection(forms, props.formKey, (s.data()['tenants'] as string[]) ?? []);
    if (!form) continue;
    let next = fixed;
    for (const field of form.def.fields ?? []) {
      const plan = form.plans[field.id];
      if (!plan || (plan.kind !== 'existing' && plan.kind !== 'new')) continue;
      const r = rewriteFixedValues(next, field.key, plan.valueMap);
      if (r.fixed[field.key] !== next[field.key]) sectionChanges.push({ id: s.id, formId: form.id, key: field.key, from: next[field.key], to: r.fixed[field.key] });
      for (const value of r.unknown) sectionUnknown.push({ id: s.id, formId: form.id, key: field.key, value });
      next = r.fixed;
    }
    if (next !== fixed) sectionFixed.set(s.id, { formId: form.id, fixed: next });
  }

  // 3. applications whose stored answer holds an old value
  const answerChanges: AnswerChange[] = [];
  for (const form of forms) {
    const target = form.def.target;
    if (target?.kind !== 'collection' || target.collectionName !== APPLICATIONS) continue;
    const changing = (form.def.fields ?? []).filter((f) => form.plans[f.id] && changesValues(form.plans[f.id]));
    if (changing.length === 0) continue;
    const apps = await db.collection(APPLICATIONS).where('tenants', 'array-contains', form.tenant).get();
    for (const app of apps.docs) {
      const data = app.data();
      for (const field of changing) {
        const valueMap = (form.plans[field.id] as Extract<FieldPlan, { valueMap: Record<string, string> }>).valueMap;
        const props = (Array.isArray(data['properties']) ? data['properties'] : []) as TypedProperty[];
        for (const p of props) {
          if (p.key === field.key && typeof p.value === 'string' && p.value in valueMap && valueMap[p.value] !== p.value) {
            answerChanges.push({ id: app.id, formId: form.id, key: field.key, where: 'property', from: p.value, to: valueMap[p.value] });
          }
        }
        const top = data[field.key];
        if (typeof top === 'string' && top in valueMap && valueMap[top] !== top) {
          answerChanges.push({ id: app.id, formId: form.id, key: field.key, where: 'top-level', from: top, to: valueMap[top] });
        }
      }
    }
  }

  // 4. the table
  const touched = forms.filter((f) => Object.values(f.plans).some((p) => p.kind !== 'skip'));
  for (const form of forms) {
    const entries = Object.entries(form.plans);
    if (entries.length === 0) continue;
    console.log(`\n=== ${form.id} «${form.def.name}» formKey ${form.def.formKey}, tenants ${form.def.tenants.join(',')}${form.def.isArchived ? ', ARCHIVED' : ''}`);
    for (const [fieldId, plan] of entries) {
      const field = form.def.fields.find((f) => f.id === fieldId);
      if (field) console.log(`  ${describePlan(field, plan)}`);
    }
    for (const c of sectionChanges.filter((c) => c.formId === form.id)) console.log(`  section ${c.id}: fixed ${c.key} ${c.from} → ${c.to}`);
    for (const u of sectionUnknown.filter((u) => u.formId === form.id)) console.log(`  section ${u.id}: fixed ${u.key} = '${u.value}' is UNKNOWN (kept)`);
    for (const a of answerChanges.filter((a) => a.formId === form.id)) console.log(`  application ${a.id}: ${a.where} ${a.key} ${a.from} → ${a.to}`);
  }
  console.log('\n--- summary');
  console.log(`lists to create: ${newLists.size}${[...newLists.values()].map((l) => `\n  ${l.name} (${l.tenants.join(',')}): ${l.items.join(' | ')}`).join('')}`);
  console.log(`definitions to rewrite: ${touched.length} (${touched.map((f) => f.id).join(', ')})`);
  console.log(`sections with fixed answers to change: ${sectionFixed.size}; unknown fixed answers: ${sectionUnknown.length}`);
  console.log(`applications with an old value: ${new Set(answerChanges.map((a) => a.id)).size}`);

  if (!args.apply && !args.applyAnswers) {
    console.log('\nDry run — nothing written to the database.');
    return;
  }

  // backup of every document that will be touched, before the first write
  const dir = resolve(args.backup);
  const backupFile = `backup-${args.apply ? 'apply' : 'answers'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  assertPrivate(dir, [backupFile]);
  mkdirSync(dir, { recursive: true });
  const refs = args.apply
    ? [...touched.map((f) => db.collection(FormDefinitionCollection).doc(f.id)), ...[...sectionFixed.keys()].map((id) => db.collection(SECTIONS).doc(id))]
    : [...new Set(answerChanges.map((a) => a.id))].map((id) => db.collection(APPLICATIONS).doc(id));
  const snaps = refs.length ? await db.getAll(...refs) : [];
  writeFileSync(join(dir, backupFile), JSON.stringify(snaps.map((s) => ({ path: s.ref.path, data: s.data() })), null, 1), { mode: 0o600, flag: 'wx' });
  console.log(`\nbackup: ${join(dir, backupFile)} (${snaps.length} documents)`);

  if (args.apply) await apply(db, forms, touched, newLists, sectionFixed);
  if (args.applyAnswers) await applyAnswers(db, answerChanges);
}

async function apply(
  db: Firestore, forms: FormPlan[], touched: FormPlan[],
  newLists: Map<string, { name: string; tenants: string[]; items: string[] }>,
  sectionFixed: Map<string, { formId: string; fixed: Record<string, string> }>,
): Promise<void> {
  // lists first: a rewritten field must never name a list that does not exist
  for (const list of newLists.values()) {
    const created = await db.runTransaction(async (tx) => {
      const same = await tx.get(db.collection(CategoryCollection).where('name', '==', list.name).where('tenants', 'array-contains', list.tenants[0]));
      if (!same.empty) return false;
      tx.create(db.collection(CategoryCollection).doc(), {
        name: list.name, tenants: list.tenants, isArchived: false, index: `n:${list.name}`, tags: '', notes: 'Formular-Auswahl (1.204)',
        i18n: '', translateItems: false, hasAbbreviation: false, items: list.items.map((name) => ({ name, icon: '' })),
      });
      return true;
    });
    console.log(`list ${list.name} (${list.tenants.join(',')}): ${created ? 'created' : 'exists, left alone'}`);
  }
  for (const form of touched) {
    const ref = db.collection(FormDefinitionCollection).doc(form.id);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const now = withId<FormDefinitionModel>(snap);
      const next = rewriteDefinition(now, form.plans);
      if (next === now) return;
      tx.update(ref, { fields: next.fields, derivedValues: next.derivedValues ?? [], confirmationVariants: next.confirmationVariants ?? [] });
    });
    console.log(`definition ${form.id} rewritten`);
  }
  for (const [id] of sectionFixed) {
    const ref = db.collection(SECTIONS).doc(id);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const props = (snap.data()?.['properties'] ?? {}) as FormSectionConfig;
      const form = formOfSection(forms, props.formKey, (snap.data()?.['tenants'] as string[]) ?? []);
      if (!form || !props.fixedValues) return;
      let next = props.fixedValues;
      for (const field of form.def.fields ?? []) {
        const plan = form.plans[field.id];
        if (plan && (plan.kind === 'existing' || plan.kind === 'new')) next = rewriteFixedValues(next, field.key, plan.valueMap).fixed;
      }
      if (next !== props.fixedValues) tx.update(ref, { 'properties.fixedValues': next });
    });
    console.log(`section ${id}: fixed answers rewritten`);
  }
}

async function applyAnswers(db: Firestore, changes: AnswerChange[]): Promise<void> {
  for (const id of new Set(changes.map((c) => c.id))) {
    const ref = db.collection(APPLICATIONS).doc(id);
    await db.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data() ?? {};
      const mine = changes.filter((c) => c.id === id);
      const patch: Record<string, unknown> = {};
      const props = (Array.isArray(data['properties']) ? data['properties'] : []) as TypedProperty[];
      const nextProps = props.map((p) => {
        const c = mine.find((m) => m.where === 'property' && m.key === p.key && m.from === p.value);
        return c ? { ...p, value: c.to } : p;
      });
      if (nextProps.some((p, i) => p !== props[i])) patch['properties'] = nextProps;
      for (const c of mine.filter((m) => m.where === 'top-level' && data[m.key] === m.from)) patch[c.key] = c.to;
      if (Object.keys(patch).length) tx.update(ref, patch);
    });
    console.log(`application ${id}: answers rewritten`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
