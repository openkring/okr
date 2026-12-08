/**
 * MIGRATION (spec 1.204 §6, Phase B) — moves the choice fields of the live form definitions from their own `options` to a
 * source of values: an existing category list, the country field, or (only when nothing fits) a new tenant list built from
 * the field's own options. Rewrites the conditions on those fields and the page sections' fixed answers (`fixedValues`), and
 * lists the `applications` whose stored answer still holds an old value.
 *
 * The plans are built from the fields that still carry `options`: once a definition is migrated its old values are gone.
 * So the answers can only be mapped together with the definitions (or before), never after.
 *
 * Modes:
 *   (default)          dry run, READ ONLY: prints a table per form; writes nothing.
 *   --apply            creates the missing lists, rewrites the sections' fixed answers, then the definitions (last, so a run
 *                      that stops half way can be repeated: the definitions still hold what the plan is built from). Each
 *                      document is written in a transaction that re-reads it; a second run changes nothing.
 *   --apply-answers    also rewrites the old values in the listed `applications`, before the definitions. Only with
 *                      --apply, or alone before --apply; refused once a definition with changed values is migrated.
 *   --backup=<dir>     where every document that will be written is saved before the first write (default
 *                      tmp/migrate-form-options, git-ignored; checked before anything is written).
 *
 * ORDER: run the dry run and look at the list of applications with an old value. If the owner agrees to map them, run
 * `--apply --apply-answers` together; otherwise `--apply` alone (the answers then keep their old values for good).
 *
 * Usage (bundled first: the repo runs .ts scripts as ESM, where extension-less imports fail):
 *   pnpm exec esbuild scripts/migrate-form-options-to-categories.ts --bundle --platform=node --packages=external \
 *     --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/migrate-form-options-to-categories.cjs
 *   node dist/scripts/migrate-form-options-to-categories.cjs                          # dry run
 *   node dist/scripts/migrate-form-options-to-categories.cjs --apply --apply-answers  # owner agrees with the answer list
 *   node dist/scripts/migrate-form-options-to-categories.cjs --apply                  # otherwise
 *
 * Tests: scripts/migrate-form-options-to-categories.logic.test.ts (bundled and run with node --test, see its header).
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type DocumentReference, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import {
  CategoryCollection, FormDefinitionCollection, type CategoryListModel, type FormDefinitionModel, type FormSectionConfig,
} from '@okr/shared-models';
import {
  NEW_LIST_NOTE, changesValues, describePlan, isOptionsField, looksMigrated, optionsSignature, planFieldMigration, rewriteApplicationAnswers,
  rewriteDefinition, rewriteFixedValues, skippedFormReason, staleFields, type AnswerChange, type ChoiceValue, type FieldPlan,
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
  /** field id → its `options` when planned (a re-read definition must still match) */
  signatures: Record<string, string>;
}
type Fixed = Record<string, ChoiceValue>;
interface SectionChange { id: string; formId: string; key: string; from: ChoiceValue; to: ChoiceValue }
interface SectionUnknown { id: string; formId: string; key: string; value: string }
type ApplicationChange = AnswerChange & { id: string; formId: string };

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

function show(value: ChoiceValue): string {
  return Array.isArray(value) ? `[${value.join(', ')}]` : value;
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

/** The fixed answers of a section, mapped by the plans of its form. */
function mapFixed(form: FormPlan, fixed: Fixed): { fixed: Fixed; changes: Omit<SectionChange, 'id' | 'formId'>[]; unknown: Omit<SectionUnknown, 'id' | 'formId'>[] } {
  const changes: Omit<SectionChange, 'id' | 'formId'>[] = [];
  const unknown: Omit<SectionUnknown, 'id' | 'formId'>[] = [];
  let next = fixed;
  for (const field of form.def.fields ?? []) {
    const plan = form.plans[field.id];
    if (!plan || (plan.kind !== 'existing' && plan.kind !== 'new')) continue;
    const r = rewriteFixedValues(next, field.key, plan.valueMap);
    if (r.fixed !== next) changes.push({ key: field.key, from: next[field.key], to: r.fixed[field.key] });
    for (const value of r.unknown) unknown.push({ key: field.key, value });
    next = r.fixed;
  }
  return { fixed: next, changes, unknown };
}

/** The fields of a form whose stored values change, with their maps. */
function changingFields(form: FormPlan): { key: string; valueMap: Record<string, string> }[] {
  return (form.def.fields ?? []).flatMap((f) => {
    const plan = form.plans[f.id];
    return plan && changesValues(plan) ? [{ key: f.key, valueMap: plan.valueMap }] : [];
  });
}

function writesApplications(form: FormPlan): boolean {
  return form.def.target?.kind === 'collection' && form.def.target.collectionName === APPLICATIONS;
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
    const signatures: Record<string, string> = {};
    for (const field of def.fields ?? []) {
      if (!isOptionsField(field)) continue;
      const skipped = skippedFormReason(d.id, def);
      plans[field.id] = skipped ? { kind: 'skip', reason: skipped } : planFieldMigration(field, tenant, categories);
      signatures[field.id] = optionsSignature(field);
    }
    return { id: d.id, def, tenant, plans, signatures };
  });
  const newLists = newListsOf(forms);

  // --apply-answers alone after --apply would find no plan for the migrated fields and silently map nothing
  if (args.applyAnswers && !args.apply) {
    const migrated = forms.filter((f) => writesApplications(f) && (f.def.fields ?? []).some((field) => looksMigrated(field, f.tenant, categories)));
    if (migrated.length > 0) {
      throw new Error(`--apply-answers refused: ${migrated.map((f) => f.id).join(', ')} is already migrated, so its old values are gone ` +
        'and its answers can no longer be mapped. Run --apply-answers together with --apply (or before it), never after.');
    }
  }

  // 2. the sections' fixed answers
  const sectionChanges: SectionChange[] = [];
  const sectionUnknown: SectionUnknown[] = [];
  const sectionFixed = new Map<string, { formId: string; fixed: Fixed }>();
  for (const s of secSnap.docs) {
    const props = (s.data()['properties'] ?? {}) as FormSectionConfig;
    const fixed = props.fixedValues as Fixed | undefined;
    if (!fixed || Object.keys(fixed).length === 0) continue;
    const form = formOfSection(forms, props.formKey, (s.data()['tenants'] as string[]) ?? []);
    if (!form) continue;
    const r = mapFixed(form, fixed);
    sectionChanges.push(...r.changes.map((c) => ({ ...c, id: s.id, formId: form.id })));
    sectionUnknown.push(...r.unknown.map((u) => ({ ...u, id: s.id, formId: form.id })));
    if (r.fixed !== fixed) sectionFixed.set(s.id, { formId: form.id, fixed: r.fixed });
  }

  // 3. applications whose stored answer holds an old value
  const answerChanges: ApplicationChange[] = [];
  for (const form of forms) {
    if (!writesApplications(form)) continue;
    const changing = changingFields(form);
    if (changing.length === 0) continue;
    const apps = await db.collection(APPLICATIONS).where('tenants', 'array-contains', form.tenant).get();
    for (const app of apps.docs) {
      const r = rewriteApplicationAnswers(app.data(), changing);
      answerChanges.push(...r.changes.map((c) => ({ ...c, id: app.id, formId: form.id })));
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
    for (const c of sectionChanges.filter((c) => c.formId === form.id)) console.log(`  section ${c.id}: fixed ${c.key} ${show(c.from)} → ${show(c.to)}`);
    for (const u of sectionUnknown.filter((u) => u.formId === form.id)) console.log(`  section ${u.id}: fixed ${u.key} = '${u.value}' is UNKNOWN (kept)`);
    for (const a of answerChanges.filter((a) => a.formId === form.id)) console.log(`  application ${a.id}: ${a.where} ${a.key} ${show(a.from)} → ${show(a.to)}`);
  }
  const appIds = [...new Set(answerChanges.map((a) => a.id))];
  console.log('\n--- summary');
  console.log(`lists to create: ${newLists.size}${[...newLists.values()].map((l) => `\n  ${l.name} (${l.tenants.join(',')}): ${l.items.join(' | ')}`).join('')}`);
  console.log(`definitions to rewrite: ${touched.length} (${touched.map((f) => f.id).join(', ')})`);
  console.log(`sections with fixed answers to change: ${sectionFixed.size}; unknown fixed answers: ${sectionUnknown.length}`);
  console.log(`applications with an old value: ${appIds.length}`);

  if (!args.apply && !args.applyAnswers) {
    console.log('\nDry run — nothing written to the database.');
    return;
  }

  // backup of every document that will be written, before the first write
  const refs: DocumentReference[] = [
    ...(args.apply ? [...sectionFixed.keys()].map((id) => db.collection(SECTIONS).doc(id)) : []),
    ...(args.applyAnswers ? appIds.map((id) => db.collection(APPLICATIONS).doc(id)) : []),
    ...(args.apply ? touched.map((f) => db.collection(FormDefinitionCollection).doc(f.id)) : []),
  ];
  const dir = resolve(args.backup);
  const mode = [args.apply && 'apply', args.applyAnswers && 'answers'].filter(Boolean).join('-');
  const backupFile = `backup-${mode}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  assertPrivate(dir, [backupFile]);
  mkdirSync(dir, { recursive: true });
  const snaps = refs.length ? await db.getAll(...refs) : [];
  writeFileSync(join(dir, backupFile), JSON.stringify(snaps.map((s) => ({ path: s.ref.path, data: s.data() })), null, 1), { mode: 0o600, flag: 'wx' });
  console.log(`\nbackup: ${join(dir, backupFile)} (${snaps.length} documents)`);

  // order: lists, sections, answers, definitions last (they hold what a repeated run plans from)
  if (args.apply) {
    await createLists(db, newLists);
    await writeSections(db, forms, [...sectionFixed.keys()]);
  }
  if (args.applyAnswers) await writeAnswers(db, forms, answerChanges);
  if (args.apply) await writeDefinitions(db, touched);
}

async function createLists(db: Firestore, newLists: Map<string, { name: string; tenants: string[]; items: string[] }>): Promise<void> {
  // a rewritten field must never name a list that does not exist
  for (const list of newLists.values()) {
    const created = await db.runTransaction(async (tx) => {
      const same = await tx.get(db.collection(CategoryCollection).where('name', '==', list.name).where('tenants', 'array-contains', list.tenants[0]));
      if (!same.empty) return false;
      tx.create(db.collection(CategoryCollection).doc(), {
        name: list.name, tenants: list.tenants, isArchived: false, index: `n:${list.name}`, tags: '', notes: NEW_LIST_NOTE,
        i18n: '', translateItems: false, hasAbbreviation: false, items: list.items.map((name) => ({ name, icon: '' })),
      });
      return true;
    });
    console.log(`list ${list.name} (${list.tenants.join(',')}): ${created ? 'created' : 'exists, left alone'}`);
  }
}

async function writeSections(db: Firestore, forms: FormPlan[], ids: string[]): Promise<void> {
  for (const id of ids) {
    const ref = db.collection(SECTIONS).doc(id);
    const written = await db.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data() ?? {};
      const props = (data['properties'] ?? {}) as FormSectionConfig;
      const fixed = props.fixedValues as Fixed | undefined;
      const form = formOfSection(forms, props.formKey, (data['tenants'] as string[]) ?? []);
      if (!form || !fixed) return false;
      const next = mapFixed(form, fixed).fixed;
      if (next === fixed) return false;
      tx.update(ref, { 'properties.fixedValues': next });
      return true;
    });
    console.log(`section ${id}: ${written ? 'fixed answers rewritten' : 'nothing to change'}`);
  }
}

async function writeAnswers(db: Firestore, forms: FormPlan[], changes: ApplicationChange[]): Promise<void> {
  for (const id of new Set(changes.map((c) => c.id))) {
    const fields = [...new Set(changes.filter((c) => c.id === id).map((c) => c.formId))]
      .flatMap((formId) => changingFields(forms.find((f) => f.id === formId) as FormPlan));
    const ref = db.collection(APPLICATIONS).doc(id);
    const written = await db.runTransaction(async (tx) => {
      const { patch } = rewriteApplicationAnswers((await tx.get(ref)).data() ?? {}, fields);
      if (Object.keys(patch).length === 0) return false;
      tx.update(ref, patch);
      return true;
    });
    console.log(`application ${id}: ${written ? 'answers rewritten' : 'nothing to change'}`);
  }
}

async function writeDefinitions(db: Firestore, touched: FormPlan[]): Promise<void> {
  const aborted: string[] = [];
  for (const form of touched) {
    const ref = db.collection(FormDefinitionCollection).doc(form.id);
    const result = await db.runTransaction(async (tx) => {
      const now = withId<FormDefinitionModel>(await tx.get(ref));
      const stale = staleFields(now, form.signatures);
      if (stale.length > 0) return `ABORTED: the options of ${stale.join(', ')} changed since they were planned; run the dry run again`;
      const next = rewriteDefinition(now, form.plans);
      if (next === now) return 'already migrated';
      tx.update(ref, { fields: next.fields, derivedValues: next.derivedValues ?? [], confirmationVariants: next.confirmationVariants ?? [] });
      return 'rewritten';
    });
    if (result.startsWith('ABORTED')) aborted.push(form.id);
    console.log(`definition ${form.id}: ${result}`);
  }
  if (aborted.length > 0) {
    console.log(`\n${aborted.length} definition(s) not written: ${aborted.join(', ')}`);
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
