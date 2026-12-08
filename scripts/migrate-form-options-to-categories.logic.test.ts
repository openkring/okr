// pnpm exec esbuild scripts/migrate-form-options-to-categories.logic.test.ts --bundle --platform=node --packages=external \
//   --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/migrate-form-options-to-categories.logic.test.cjs
// node --test dist/scripts/migrate-form-options-to-categories.logic.test.cjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CategoryListModel, Field, FormDefinitionModel } from '@okr/shared-models';
import {
  NEW_LIST_NOTE, changesValues, looksMigrated, planFieldMigration, rewriteApplicationAnswers, rewriteDefinition, rewriteFixedValues, staleFields, toSnakeCase,
  optionsSignature, skippedFormReason, type FieldPlan,
} from './migrate-form-options-to-categories.logic';

const base = { label: 'L', required: false, width: 'full', order: 1 } as const;
const list = (name: string, tenants: string[], items: [string, number?][]): CategoryListModel =>
  ({ okey: name, name, tenants, isArchived: false, items: items.map(([n, price]) => ({ name: n, icon: '', price })) } as unknown as CategoryListModel);

const SUBJECT_OPTIONS = [
  { label: 'Allgemeine Anfrage', value: 'general' }, { label: 'Kursanmeldung', value: 'course' },
  { label: 'Bootshaus-Projekt', value: 'boathouse' }, { label: 'Jugendliche', value: 'juniors' },
  { label: 'Prävention', value: 'prevention' }, { label: 'App Support', value: 'appSupport' },
];
const subject = { ...base, id: 'subject', key: 'subject', type: 'dropdown', options: SUBJECT_OPTIONS } as unknown as Field;
const membershipType = {
  ...base, id: 'membershipType', key: 'membershipType', type: 'radio', options: [
    { value: 'student', label: 'SchülerIn – Jahresbeitrag CHF 15.–' }, { value: 'single', label: 'Einzelmitglied – Jahresbeitrag CHF 25.–' },
    { value: 'family', label: 'Familienmitglied – Jahresbeitrag CHF 35.–' }, { value: 'legal', label: 'Juristische Person – Jahresbeitrag CHF 60.–' },
  ],
} as unknown as Field;
const country = { ...base, id: 'countryCode', key: 'countryCode', type: 'dropdown', options: [{ label: 'Schweiz', value: 'CH' }, { label: 'USA', value: 'US' }] } as unknown as Field;
const CATEGORIES = [
  list('gender', ['system', 'scs'], [['male'], ['female'], ['other']]),
  list('mcat_la21staefa', ['la21staefa'], [['active', 25], ['junior', 15], ['family', 35], ['family-member', 0], ['organisation', 60]]),
];

test('scs subject → new list contact_subject with the 6 labels in order', () => {
  const plan = planFieldMigration(subject, 'scs', CATEGORIES);
  assert.equal(plan.kind, 'new');
  if (plan.kind !== 'new') return;
  assert.equal(plan.list.name, 'contact_subject');
  assert.deepEqual(plan.list.items, ['Allgemeine Anfrage', 'Kursanmeldung', 'Bootshaus-Projekt', 'Jugendliche', 'Prävention', 'App Support']);
  assert.equal(plan.valueMap['juniors'], 'Jugendliche');
  assert.ok(changesValues(plan));
});

test('a second run finds contact_subject and reuses it', () => {
  const created = list('contact_subject', ['scs'], SUBJECT_OPTIONS.map((o) => [o.label]));
  const plan = planFieldMigration(subject, 'scs', [...CATEGORIES, created]);
  assert.equal(plan.kind, 'existing');
  if (plan.kind === 'existing') assert.equal(plan.valueMap['juniors'], 'Jugendliche');
});

test('a list of the new name with other items is not overwritten', () => {
  const plan = planFieldMigration(subject, 'scs', [...CATEGORIES, list('contact_subject', ['scs'], [['x']])]);
  assert.equal(plan.kind, 'skip');
});

test('la21staefa membershipType → existing mcat_la21staefa, display radio, with prices', () => {
  const plan = planFieldMigration(membershipType, 'la21staefa', CATEGORIES);
  assert.deepEqual(plan, { kind: 'existing', categoryName: 'mcat_la21staefa', valueMap: { student: 'junior', single: 'active', family: 'family', legal: 'organisation' } });
  const def = { fields: [membershipType], derivedValues: [], confirmationVariants: [] } as unknown as FormDefinitionModel;
  const field = rewriteDefinition(def, { membershipType: plan }).fields[0] as unknown as Record<string, unknown>;
  assert.equal(field['type'], 'category');
  assert.equal(field['categoryName'], 'mcat_la21staefa');
  assert.equal(field['display'], 'radio');
  assert.equal(field['showPrice'], true);
  assert.equal(field['options'], undefined);
});

test('scs countryCode → country', () => {
  const plan = planFieldMigration(country, 'scs', CATEGORIES);
  assert.deepEqual(plan, { kind: 'country' });
  const def = { fields: [country] } as unknown as FormDefinitionModel;
  const field = rewriteDefinition(def, { countryCode: plan }).fields[0] as unknown as Record<string, unknown>;
  assert.equal(field['type'], 'country');
  assert.equal(field['options'], undefined);
});

test('an existing list whose item names equal the values is used as is', () => {
  const g = { ...base, id: 'g', key: 'gender', type: 'radio', options: [{ value: 'male', label: 'M' }, { value: 'female', label: 'F' }, { value: 'other', label: 'O' }] } as unknown as Field;
  assert.deepEqual(planFieldMigration(g, 'scs', CATEGORIES), { kind: 'existing', categoryName: 'gender', valueMap: { male: 'male', female: 'female', other: 'other' } });
});

test('other fields: new list named by snake_case key, allowOther kept, conditions mapped', () => {
  const prior = { ...base, id: 'priorKnowledge', key: 'priorKnowledge', type: 'radio', allowOther: true, options: [{ label: 'Keine', value: 'keine' }, { label: 'Etwas', value: 'etwas' }] } as unknown as Field;
  const plan = planFieldMigration(prior, 'scs', CATEGORIES);
  assert.equal(plan.kind, 'new');
  if (plan.kind === 'new') assert.equal(plan.list.name, 'prior_knowledge');
  const dependent = { ...base, id: 'd', key: 'd', type: 'text', visibleIf: { match: 'all', conditions: [{ fieldId: 'priorKnowledge', op: 'in', value: ['etwas', 'other'] }] } } as Field;
  const def = { fields: [prior, dependent], derivedValues: [], confirmationVariants: [] } as unknown as FormDefinitionModel;
  const out = rewriteDefinition(def, { priorKnowledge: plan });
  assert.equal((out.fields[0] as unknown as Record<string, unknown>)['allowOther'], true);
  assert.deepEqual(out.fields[1].visibleIf?.conditions[0].value, ['Etwas', 'other']);
  assert.equal(toSnakeCase('membershipType'), 'membership_type');
});

test('fixed values: juniors → Jugendliche; junior is unknown and kept', () => {
  const plan = planFieldMigration(subject, 'scs', CATEGORIES) as Extract<FieldPlan, { kind: 'new' }>;
  assert.deepEqual(rewriteFixedValues({ subject: 'juniors' }, 'subject', plan.valueMap), { fixed: { subject: 'Jugendliche' }, unknown: [] });
  assert.deepEqual(rewriteFixedValues({ subject: 'junior' }, 'subject', plan.valueMap), { fixed: { subject: 'junior' }, unknown: ['junior'] });
  assert.deepEqual(rewriteFixedValues({ subject: 'Jugendliche' }, 'subject', plan.valueMap), { fixed: { subject: 'Jugendliche' }, unknown: [] });
});

test('rewriteDefinition twice gives the same document', () => {
  const dependent = { ...base, id: 'd', key: 'd', type: 'text', visibleIf: { match: 'all', conditions: [{ fieldId: 'subject', op: 'equals', value: 'juniors' }] } } as Field;
  const def = {
    okey: 'scsContact', tenants: ['scs'], fields: [subject, country, dependent],
    derivedValues: [{ key: 'k', cases: [{ when: { match: 'all', conditions: [{ fieldId: 'subject', op: 'equals', value: 'course' }] }, value: 'x' }] }],
    confirmationVariants: [{ when: { match: 'any', conditions: [{ fieldId: 'subject', op: 'in', value: ['general'] }] }, message: 'm' }],
  } as unknown as FormDefinitionModel;
  const plans = { subject: planFieldMigration(subject, 'scs', CATEGORIES), countryCode: planFieldMigration(country, 'scs', CATEGORIES) };
  const once = rewriteDefinition(def, plans);
  const twice = rewriteDefinition(once, plans);
  assert.deepEqual(twice, once);
  assert.equal(once.fields[2].visibleIf?.conditions[0].value, 'Jugendliche');
  assert.equal(once.derivedValues[0].cases[0].when.conditions[0].value, 'Kursanmeldung');
  assert.deepEqual(once.confirmationVariants[0].when.conditions[0].value, ['Allgemeine Anfrage']);
  // the plan of the migrated field is now skip, and leaves it alone
  assert.equal(planFieldMigration(once.fields[0], 'scs', CATEGORIES).kind, 'skip');
});

test('checkbox with options → checkboxes; string[] fixed values and answers are mapped item by item', () => {
  const interests = { ...base, id: 'interests', key: 'interests', type: 'checkbox', options: [{ label: 'Rudern', value: 'row' }, { label: 'Segeln', value: 'sail' }] } as Field;
  const plan = planFieldMigration(interests, 'scs', CATEGORIES);
  assert.equal(plan.kind, 'new');
  if (plan.kind !== 'new') return;
  const field = rewriteDefinition({ fields: [interests] } as unknown as FormDefinitionModel, { interests: plan }).fields[0] as unknown as Record<string, unknown>;
  assert.equal(field['display'], 'checkboxes');
  assert.deepEqual(rewriteFixedValues({ interests: ['row', 'other', 'x'] }, 'interests', plan.valueMap), { fixed: { interests: ['Rudern', 'other', 'x'] }, unknown: ['x'] });
  const data = { interests: ['row', 'sail'], properties: [{ key: 'interests', type: 'string', value: 'sail', label: 'L' }] };
  const once = rewriteApplicationAnswers(data, [{ key: 'interests', valueMap: plan.valueMap }]);
  assert.deepEqual(once.patch['interests'], ['Rudern', 'Segeln']);
  assert.equal((once.patch['properties'] as { value: string }[])[0].value, 'Segeln');
  // a second run on the written answers changes nothing
  assert.deepEqual(rewriteApplicationAnswers({ ...data, ...once.patch }, [{ key: 'interests', valueMap: plan.valueMap }]).patch, {});
});

test('answers: la21staefa membershipType student → junior, already mapped values are done', () => {
  const plan = planFieldMigration(membershipType, 'la21staefa', CATEGORIES) as Extract<FieldPlan, { kind: 'existing' }>;
  const fields = [{ key: 'membershipType', valueMap: plan.valueMap }];
  const r = rewriteApplicationAnswers({ properties: [{ key: 'membershipType', type: 'string', value: 'student', label: 'L' }] }, fields);
  assert.deepEqual(r.changes, [{ key: 'membershipType', where: 'property', from: 'student', to: 'junior' }]);
  assert.deepEqual(rewriteApplicationAnswers({ properties: [{ key: 'membershipType', type: 'string', value: 'junior', label: 'L' }] }, fields).patch, {});
});

test('staleFields: changed options abort, migrated fields do not', () => {
  const sig = { subject: optionsSignature(subject) };
  assert.deepEqual(staleFields({ fields: [subject] } as unknown as FormDefinitionModel, sig), []);
  const edited = { ...subject, options: [...(subject as unknown as { options: object[] }).options, { label: 'Neu', value: 'new' }] } as unknown as Field;
  assert.deepEqual(staleFields({ fields: [edited] } as unknown as FormDefinitionModel, sig), ['subject']);
  const migrated = rewriteDefinition({ fields: [subject] } as unknown as FormDefinitionModel, { subject: planFieldMigration(subject, 'scs', CATEGORIES) });
  assert.deepEqual(staleFields(migrated, sig), []);
});

test('looksMigrated: explicit and migration-made lists only', () => {
  const plans = { membershipType: planFieldMigration(membershipType, 'la21staefa', CATEGORIES) };
  const la = rewriteDefinition({ fields: [membershipType] } as unknown as FormDefinitionModel, plans).fields[0];
  assert.equal(looksMigrated(la, 'la21staefa', CATEGORIES), true);
  const gender = { ...base, id: 'gender', key: 'gender', type: 'category', categoryName: 'gender' } as Field;
  assert.equal(looksMigrated(gender, 'scs', CATEGORIES), false);
  const made = { ...list('prior_knowledge', ['scs'], [['Keine']]), notes: NEW_LIST_NOTE } as CategoryListModel;
  const prior = { ...base, id: 'p', key: 'priorKnowledge', type: 'category', categoryName: 'prior_knowledge' } as Field;
  assert.equal(looksMigrated(prior, 'scs', [...CATEGORIES, made]), true);
});

test('skippedFormReason: the archived course registration is left alone, by id or formKey; other forms are migrated', () => {
  assert.match(skippedFormReason('scsCourseRegistration', { formKey: 'x' }) ?? '', /Kursanmeldung/);
  assert.match(skippedFormReason('someDocId', { formKey: 'scsCourseRegistration' }) ?? '', /Kursanmeldung/);
  assert.equal(skippedFormReason('scsContact', { formKey: 'scsContact' }), undefined);
  assert.equal(skippedFormReason('scsContact', { formKey: undefined as unknown as string }), undefined);
});
