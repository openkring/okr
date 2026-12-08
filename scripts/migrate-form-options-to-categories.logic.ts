/**
 * The pure part of migrate-form-options-to-categories.ts (spec 1.204 §6): which source of values each choice field with
 * `options` moves to, the rewritten form definition, and the page sections' fixed answers.
 */
import {
  OTHER_OPTION_VALUE, type CategoryDisplay, type CategoryListModel, type Field, type FieldCondition,
  type FormDefinitionModel, type VisibilityRule,
} from '@okr/shared-models';

export type FieldPlan =
  | { kind: 'existing'; categoryName: string; valueMap: Record<string, string> }
  | { kind: 'country' }
  | { kind: 'new'; list: { name: string; items: string[] }; valueMap: Record<string, string> }
  | { kind: 'skip'; reason: string };

/** Existing lists whose item names differ from the option values: tenant → field key → list and value → item name (§3.3). */
export const EXPLICIT_MAPPINGS: Record<string, Record<string, { list: string; map: Record<string, string> }>> = {
  la21staefa: {
    membershipType: { list: 'mcat_la21staefa', map: { student: 'junior', single: 'active', family: 'family', legal: 'organisation' } },
  },
};

/** The name of a new list where it is not the snake_case field key: tenant → field key → list name (§3.1). */
export const NEW_LIST_NAMES: Record<string, Record<string, string>> = {
  scs: { subject: 'contact_subject' },
};

const COUNTRY_KEY = 'countryCode';
const ISO_ALPHA2 = /^[A-Z]{2}$/;
/** An option label that names a price, e.g. «Jahresbeitrag CHF 25.–». */
const PRICE_IN_LABEL = /\bCHF\s*\d/;

/** The retired option shape (removed from shared-models in 1.204 phase C; kept here only to read legacy data). */
type LegacyOption = { label: string; value: string };
/** A legacy dropdown / radio / checkbox that carries its own `options`. `type` is a plain string: those types no longer exist in `Field`. */
type LegacyChoiceField = { type: string; options: LegacyOption[]; allowOther?: boolean };
type ChoiceField = Field & LegacyChoiceField;

/** A dropdown, radio or checkbox that still carries its own `options` (the fields this migration moves). */
export function isOptionsField(field: Field): field is ChoiceField {
  const options = (field as { options?: unknown }).options;
  const type: string = field.type;
  return (type === 'dropdown' || type === 'radio' || type === 'checkbox') && Array.isArray(options) && options.length > 0;
}

export function displayOf(type: string): CategoryDisplay {
  return type === 'radio' ? 'radio' : type === 'checkbox' ? 'checkboxes' : 'select';
}

/** `priorKnowledge` → `prior_knowledge`. */
export function toSnakeCase(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
}

/** Lists the tenant can see: its own and the system lists, not archived. */
export function visibleLists(categories: CategoryListModel[], tenantId: string): CategoryListModel[] {
  return categories.filter((c) => !c.isArchived && Array.isArray(c.tenants) && (c.tenants.includes(tenantId) || c.tenants.includes('system')));
}

function itemNames(list: CategoryListModel): string[] {
  return (list.items ?? []).map((i) => i.name);
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && a.every((v) => b.includes(v));
}

function otherConflict(field: ChoiceField, names: string[]): string | undefined {
  return field.allowOther && names.includes(OTHER_OPTION_VALUE)
    ? `allowOther, but the list has an item named '${OTHER_OPTION_VALUE}'` : undefined;
}

/**
 * Forms the migration leaves alone, by document id or formKey, with the owner's reason. Their fields keep their `options`
 * and no list is created for them.
 */
export const SKIPPED_FORMS: Record<string, string> = {
  scsCourseRegistration: 'archived «Kursanmeldung», left unmigrated by the owner (2026-12-08); no prior_knowledge list',
};

/** Why a form is skipped as a whole, or undefined when it is migrated. */
export function skippedFormReason(id: string, def: Pick<FormDefinitionModel, 'formKey'>): string | undefined {
  return SKIPPED_FORMS[id] ?? (def.formKey ? SKIPPED_FORMS[def.formKey] : undefined);
}

/** The target of one field with `options` (spec 1.204 §6.1–6.2); `skip` for every other field. */
export function planFieldMigration(field: Field, tenantId: string, categories: CategoryListModel[]): FieldPlan {
  if (!isOptionsField(field)) return { kind: 'skip', reason: 'no options' };
  const values = field.options.map((o) => o.value);
  const lists = visibleLists(categories, tenantId);

  if (field.key === COUNTRY_KEY) {
    const bad = values.filter((v) => !ISO_ALPHA2.test(v));
    return bad.length ? { kind: 'skip', reason: `country values are not ISO alpha-2: ${bad.join(', ')}` } : { kind: 'country' };
  }

  const explicit = EXPLICIT_MAPPINGS[tenantId]?.[field.key];
  if (explicit) {
    const list = lists.find((c) => c.name === explicit.list);
    if (!list) return { kind: 'skip', reason: `list ${explicit.list} not found for ${tenantId}` };
    const unmapped = values.filter((v) => !(v in explicit.map));
    if (unmapped.length) return { kind: 'skip', reason: `values without a mapping to ${explicit.list}: ${unmapped.join(', ')}` };
    const missing = Object.values(explicit.map).filter((n) => !itemNames(list).includes(n));
    if (missing.length) return { kind: 'skip', reason: `${explicit.list} has no item ${missing.join(', ')}` };
    const conflict = otherConflict(field, itemNames(list));
    if (conflict) return { kind: 'skip', reason: conflict };
    const valueMap = Object.fromEntries(values.map((v) => [v, explicit.map[v]]));
    return { kind: 'existing', categoryName: list.name, valueMap };
  }

  const matching = lists.filter((c) => sameSet(itemNames(c), values));
  if (matching.length > 1) return { kind: 'skip', reason: `several lists match the values: ${matching.map((c) => c.name).join(', ')}` };
  if (matching.length === 1) {
    const conflict = otherConflict(field, values);
    if (conflict) return { kind: 'skip', reason: conflict };
    return { kind: 'existing', categoryName: matching[0].name, valueMap: Object.fromEntries(values.map((v) => [v, v])) };
  }

  const name = NEW_LIST_NAMES[tenantId]?.[field.key] ?? toSnakeCase(field.key);
  const items = field.options.map((o) => (o.label ?? '').trim());
  if (items.some((i) => !i)) return { kind: 'skip', reason: 'an option has no label' };
  if (new Set(items).size !== items.length) return { kind: 'skip', reason: 'two options have the same label' };
  if (items.includes(OTHER_OPTION_VALUE)) return { kind: 'skip', reason: `an option label is '${OTHER_OPTION_VALUE}'` };
  const valueMap = Object.fromEntries(field.options.map((o, i) => [o.value, items[i]]));
  // a list of that name already exists (a second run, or the same options on another form): reuse it only when it is the same
  const named = lists.filter((c) => c.name === name);
  if (named.length > 0) {
    return named.some((c) => sameSet(itemNames(c), items) && c.tenants.includes(tenantId))
      ? { kind: 'existing', categoryName: name, valueMap }
      : { kind: 'skip', reason: `a list ${name} exists with other items` };
  }
  return { kind: 'new', list: { name, items }, valueMap };
}

/** True when at least one stored value changes. */
export function changesValues(plan: FieldPlan): plan is Extract<FieldPlan, { valueMap: Record<string, string> }> {
  return (plan.kind === 'existing' || plan.kind === 'new') && Object.entries(plan.valueMap).some(([from, to]) => from !== to);
}

function mapValue(value: string, valueMap: Record<string, string>): string {
  return Object.prototype.hasOwnProperty.call(valueMap, value) ? valueMap[value] : value;
}

function mapCondition(c: FieldCondition, maps: Record<string, Record<string, string>>): FieldCondition {
  const valueMap = maps[c.fieldId];
  if (!valueMap || c.value === undefined) return c;
  if (typeof c.value === 'string') return { ...c, value: mapValue(c.value, valueMap) };
  if (Array.isArray(c.value)) return { ...c, value: c.value.map((v) => (typeof v === 'string' ? mapValue(v, valueMap) : v)) };
  return c;
}

function mapRule(rule: VisibilityRule | undefined, maps: Record<string, Record<string, string>>): VisibilityRule | undefined {
  if (!rule || !Array.isArray(rule.conditions)) return rule;
  return { ...rule, conditions: rule.conditions.map((c) => mapCondition(c, maps)) };
}

function rewriteField(field: ChoiceField, plan: FieldPlan): Field {
  const { options, allowOther, type, ...base } = field as ChoiceField & Record<string, unknown>;
  void options; void type;
  if (plan.kind === 'country') return { ...base, type: 'country' } as Field;
  if (plan.kind !== 'existing' && plan.kind !== 'new') return field;
  const categoryName = plan.kind === 'existing' ? plan.categoryName : plan.list.name;
  const showPrice = (field.options ?? []).some((o) => PRICE_IN_LABEL.test(o.label ?? ''));
  return {
    ...base, type: 'category', categoryName, display: displayOf(field.type),
    ...(showPrice ? { showPrice: true } : {}),
    ...(allowOther ? { allowOther: true } : {}),
  } as Field;
}

/**
 * The definition with every planned field moved to `category` / `country`, and the values of the conditions on those fields
 * (visibility rules, derived values, confirmation variants) mapped. Fields already moved are left alone, so a second run
 * gives the same document.
 */
export function rewriteDefinition(def: FormDefinitionModel, plans: Record<string, FieldPlan>): FormDefinitionModel {
  const moving = (def.fields ?? []).filter((f) => isOptionsField(f) && plans[f.id] && plans[f.id].kind !== 'skip');
  if (moving.length === 0) return def;
  const maps: Record<string, Record<string, string>> = {};
  for (const f of moving) {
    const plan = plans[f.id];
    if (plan.kind === 'existing' || plan.kind === 'new') maps[f.id] = plan.valueMap;
  }
  const movingIds = new Set(moving.map((f) => f.id));
  const fields = def.fields.map((f) => {
    const moved = movingIds.has(f.id) ? rewriteField(f as ChoiceField, plans[f.id]) : f;
    return moved.visibleIf ? { ...moved, visibleIf: mapRule(moved.visibleIf, maps) } as Field : moved;
  });
  const result: FormDefinitionModel = { ...def, fields };
  if (Array.isArray(def.derivedValues)) {
    result.derivedValues = def.derivedValues.map((d) => ({ ...d, cases: (d.cases ?? []).map((c) => ({ ...c, when: mapRule(c.when, maps) as VisibilityRule })) }));
  }
  if (Array.isArray(def.confirmationVariants)) {
    result.confirmationVariants = def.confirmationVariants.map((v) => ({ ...v, when: mapRule(v.when, maps) as VisibilityRule }));
  }
  return result;
}

/** A stored answer or fixed value: one choice, or several (checkbox with options). */
export type ChoiceValue = string | string[];

function hasKey(map: Record<string, string>, value: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, value);
}

/**
 * One stored value mapped. Old values become new ones; a value that is already a new one is done (a re-run changes
 * nothing); any other value is kept and reported in `unknown`. Arrays are mapped item by item.
 */
export function mapChoiceValue(value: ChoiceValue, valueMap: Record<string, string>): { value: ChoiceValue; unknown: string[] } {
  const targets = new Set(Object.values(valueMap));
  const one = (v: string): { v: string; unknown?: string } =>
    v === '' || v === OTHER_OPTION_VALUE ? { v } : hasKey(valueMap, v) ? { v: valueMap[v] } : targets.has(v) ? { v } : { v, unknown: v };
  if (Array.isArray(value)) {
    const mapped = value.map((v) => (typeof v === 'string' ? one(v) : { v }));
    const changed = mapped.some((m, i) => m.v !== value[i]);
    return { value: changed ? mapped.map((m) => m.v) : value, unknown: mapped.flatMap((m) => (m.unknown ? [m.unknown] : [])) };
  }
  if (typeof value !== 'string') return { value, unknown: [] };
  const m = one(value);
  return { value: m.v, unknown: m.unknown ? [m.unknown] : [] };
}

/**
 * A page section's fixed answer of field `key`, mapped (see `mapChoiceValue`). Unknown values are kept and reported (the
 * owner decides). Returns the same object when nothing changes.
 */
export function rewriteFixedValues<T extends Record<string, ChoiceValue>>(fixed: T, key: string, valueMap: Record<string, string>): { fixed: T; unknown: string[] } {
  if (!fixed || !Object.prototype.hasOwnProperty.call(fixed, key)) return { fixed, unknown: [] };
  const value = fixed[key];
  if (value === undefined || value === null) return { fixed, unknown: [] };
  const r = mapChoiceValue(value, valueMap);
  return { fixed: r.value === value ? fixed : { ...fixed, [key]: r.value }, unknown: r.unknown };
}

export interface AnswerChange { key: string; where: 'property' | 'top-level'; from: ChoiceValue; to: ChoiceValue }

/**
 * The stored answers of one application (typed `properties` and top-level fields), mapped for the given fields.
 * `patch` holds only what changes (empty when done); unknown values are reported, never changed.
 */
export function rewriteApplicationAnswers(
  data: Record<string, unknown>, fields: { key: string; valueMap: Record<string, string> }[],
): { patch: Record<string, unknown>; changes: AnswerChange[]; unknown: string[] } {
  const patch: Record<string, unknown> = {};
  const changes: AnswerChange[] = [];
  const unknown: string[] = [];
  const props = Array.isArray(data['properties']) ? (data['properties'] as { key: string; value: unknown }[]) : [];
  let nextProps = props;
  for (const { key, valueMap } of fields) {
    nextProps = nextProps.map((p) => {
      if (p?.key !== key || (typeof p.value !== 'string' && !Array.isArray(p.value))) return p;
      const r = mapChoiceValue(p.value as ChoiceValue, valueMap);
      unknown.push(...r.unknown);
      if (r.value === p.value) return p;
      changes.push({ key, where: 'property', from: p.value as ChoiceValue, to: r.value });
      return { ...p, value: r.value };
    });
    const top = data[key];
    if (typeof top === 'string' || Array.isArray(top)) {
      const r = mapChoiceValue(top as ChoiceValue, valueMap);
      unknown.push(...r.unknown);
      if (r.value !== top) {
        patch[key] = r.value;
        changes.push({ key, where: 'top-level', from: top as ChoiceValue, to: r.value });
      }
    }
  }
  if (nextProps !== props && nextProps.some((p, i) => p !== props[i])) patch['properties'] = nextProps;
  return { patch, changes, unknown };
}

/** The `options` of a field as a comparable string ('' when it has none). */
export function optionsSignature(field: Field | undefined): string {
  return field && isOptionsField(field) ? JSON.stringify(field.options.map((o) => [o.value, o.label])) : '';
}

/**
 * Fields whose stored `options` differ from the ones the plan was built from (the definition was edited since the dry
 * run). A field that has no `options` any more is not stale: it is already migrated and `rewriteDefinition` leaves it.
 */
export function staleFields(def: FormDefinitionModel, planned: Record<string, string>): string[] {
  return Object.entries(planned).filter(([id, sig]) => {
    const now = optionsSignature((def.fields ?? []).find((f) => f.id === id));
    return now !== '' && now !== sig;
  }).map(([id]) => id);
}

/** The `notes` of a list this migration creates; it tells a list made from a form's options from any other one. */
export const NEW_LIST_NOTE = 'Formular-Auswahl (1.204)';

/**
 * A field this migration already moved AND whose values changed (a category field on a list of `EXPLICIT_MAPPINGS`, or
 * on a list this migration created): its old values can no longer be planned, so its answers cannot be mapped any more.
 */
export function looksMigrated(field: Field, tenantId: string, categories: CategoryListModel[]): boolean {
  if (field.type !== 'category') return false;
  const name = (field as { categoryName?: string }).categoryName;
  if (name === EXPLICIT_MAPPINGS[tenantId]?.[field.key]?.list) return true;
  return visibleLists(categories, tenantId).some((c) => c.name === name && c.notes === NEW_LIST_NOTE);
}

/** One line of the dry-run table. */
export function describePlan(field: Field, plan: FieldPlan): string {
  const head = `${field.key} (${field.type}, id ${field.id})`;
  switch (plan.kind) {
    case 'skip': return `${head} → SKIP: ${plan.reason}`;
    case 'country': return `${head} → country`;
    case 'existing':
    case 'new': {
      const target = plan.kind === 'new' ? `NEW list ${plan.list.name} [${plan.list.items.join(' | ')}]` : `existing list ${plan.categoryName}`;
      const changes = Object.entries(plan.valueMap).filter(([a, b]) => a !== b).map(([a, b]) => `${a} → ${b}`);
      return `${head} → category ${target}, display ${displayOf(field.type)}; values: ${changes.length ? changes.join(', ') : 'unchanged'}`;
    }
  }
}
