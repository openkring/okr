// libs/content/pdf-template/util/src/lib/template-editor.util.ts
// What the template editor does with form fields and findings (spec 1.246), without Angular. As in
// template-fields.util, `Handlebars.parse` is passed in.
import { FIELD_KEY_PATTERN, isInputField } from '@okr/forms-util';
import type { Field, FieldType } from '@okr/shared-models';
import { escapeHtml, fill, getCountryName } from '@okr/shared-util-core';
import { exampleAnswers, printAnswers } from './template-answers.util';
import {
  isBlocking, renamePlaceholder, RESERVED_FIELD_KEYS, standardPlaceholders,
  type HbsParse, type TemplateFinding, type TemplateSource,
} from './template-fields.util';

// ──────────────────────────────────────────
// Fields
// ──────────────────────────────────────────

/**
 * A new field at the end of the form, with a key that is still free when none is given. Optional properties are
 * left out, never set to `undefined`, which Firestore refuses.
 */
export function newTemplateField(type: FieldType, fields: Field[], init: { key?: string; label: string }): Field {
  return {
    id: crypto.randomUUID(),
    key: init.key ?? freeKey(fields),
    label: init.label,
    type,
    required: false,
    width: 'full',
    order: fields.length,
    ...typeDefaults(type),
  } as Field;
}

/** The fields numbered in the order of the list. */
export function withFieldOrder(fields: Field[]): Field[] {
  return fields.map((field, order) => ({ ...field, order }));
}

/** Whether a field with this key can be added: a plain name that is neither reserved nor in use. */
export function canCreateField(name: string, fields: Field[]): boolean {
  return FIELD_KEY_PATTERN.test(name) && !RESERVED_FIELD_KEYS.includes(name) && !fields.some((field) => field.key === name);
}

function freeKey(fields: Field[]): string {
  const used = new Set(fields.map((field) => field.key));
  let n = 1;
  while (used.has(`field${n}`)) n++;
  return `field${n}`;
}

function typeDefaults(type: FieldType): object {
  switch (type) {
    case 'category': return { categoryName: '', display: 'select' };
    // the field dialog hides the filter in a template, so a picker starts with all records
    case 'person':
    case 'org':
    case 'resource': return { filter: '', allowCustom: true };
    case 'paragraph': return { isIndented: true, isSmall: true };
    default: return {};
  }
}

// ──────────────────────────────────────────
// Findings
// ──────────────────────────────────────────

/** One row of the list of findings: the same finding on several lines is one row. */
export interface FindingRow {
  kind: TemplateFinding['kind'];
  /** the path as it is written; for `unused` the label of the field, else empty */
  name: string;
  /** the technical message of `compile`, else empty */
  detail: string;
  /** without duplicates; empty for a finding in a partial */
  lines: number[];
  isBlocking: boolean;
  canCreate: boolean;
}

/** The findings as rows, the blocking ones first. */
export function groupFindings(findings: TemplateFinding[], fields: Field[]): FindingRow[] {
  const rows = new Map<string, FindingRow>();
  for (const finding of findings) {
    const name = 'name' in finding ? finding.name : '';
    const detail = finding.kind === 'compile' ? finding.message : '';
    const id = JSON.stringify([finding.kind, name, detail]);
    const row = rows.get(id) ?? {
      kind: finding.kind,
      name: finding.kind === 'unused' ? labelOf(name, fields) : name,
      detail,
      lines: [],
      isBlocking: isBlocking(finding),
      canCreate: finding.kind === 'unknown' && canCreateField(name, fields),
    };
    if ('line' in finding && finding.line !== undefined && !row.lines.includes(finding.line)) row.lines.push(finding.line);
    rows.set(id, row);
  }
  return [...rows.values()].sort((a, b) => Number(b.isBlocking) - Number(a.isBlocking));
}

/** Fills content of a template into the text of an alert, which the apps render as HTML. */
export function alertText(text: string, params: Record<string, string>): string {
  return fill(text, Object.fromEntries(Object.entries(params).map(([name, value]) => [name, escapeHtml(value)])));
}

/** One text for an alert, for all findings that do not block publishing; empty without any. */
export function publishWarnings(
  findings: TemplateFinding[], fields: Field[], texts: { unused: string; noSignatures: string },
): string {
  const names = findings.flatMap((finding) => finding.kind === 'unused' ? [labelOf(finding.name, fields)] : []);
  return [
    names.length > 0 ? alertText(texts.unused, { names: names.join(', ') }) : '',
    findings.some((finding) => finding.kind === 'noSignatures') ? texts.noSignatures : '',
  ].filter((text) => text !== '').join(' ');
}

function labelOf(key: string, fields: Field[]): string {
  return fields.find((field) => field.key === key)?.label || key;
}

// ──────────────────────────────────────────
// Placeholders
// ──────────────────────────────────────────

export interface PlaceholderOption {
  /** the label of the field; empty for a standard value */
  label: string;
  /** what is inserted */
  text: string;
}

/** What «Feld einfügen» offers: the fields, a number also as an amount, a long text with its line breaks, a checkbox as a condition, then the standard values. */
export function placeholderOptions(fields: Field[]): PlaceholderOption[] {
  const own = fields.filter((field) => isInputField(field)).flatMap((field) => {
    const label = field.label || field.key;
    if (field.type === 'checkbox') return [{ label, text: condition(field.key) }];
    if (field.type === 'text' && field.multiline) return [{ label, text: `{{formatLines ${field.key}}}` }];
    const plain = { label, text: `{{${field.key}}}` };
    return field.type === 'number' ? [plain, { label, text: `{{formatAmount ${field.key}}}` }] : [plain];
  });
  const standard = standardPlaceholders().map((name) => ({ label: '', text: STANDARD_FLAGS.includes(name) ? condition(name) : `{{${name}}}` }));
  return [...own, ...standard];
}

/** The standard values that are yes or no, and would print `true`. */
const STANDARD_FLAGS: readonly string[] = ['recipient.isOrg'];

function condition(name: string): string {
  return `{{#if ${name}}}{{/if}}`;
}

/** Renames a placeholder in the text and in the partials. `undefined` when none of them uses it. */
export function renameInTexts(
  source: Pick<TemplateSource, 'html' | 'partials'>, from: string, to: string, parse: HbsParse,
): { html: string; partials: Record<string, string> } | undefined {
  const old = source.partials ?? {};
  const html = renamePlaceholder(source.html, from, to, parse);
  const partials = Object.fromEntries(Object.entries(old).map(([name, text]) => [name, renamePlaceholder(text, from, to, parse)]));
  const isChanged = html !== source.html || Object.keys(old).some((name) => partials[name] !== old[name]);
  return isChanged ? { html, partials } : undefined;
}

// ──────────────────────────────────────────
// Preview
// ──────────────────────────────────────────

/** Example standard values, so that a preview shows a complete contract. The dates would show a swap of day and month. */
const EXAMPLE_STANDARD_VALUES = {
  recipient: { name: 'Muster AG', street: 'Musterstrasse 1', zipCity: '8000 Zürich', isOrg: true },
  contact: { name: 'Anna Muster', firstName: 'Anna', lastName: 'Muster' },
  sender: { name: 'Beispiel GmbH', street: 'Beispielweg 2', zipCity: '8712 Stäfa' },
  contract: { name: 'Mustervertrag', number: '2026-001', startDate: '01.02.2027', endDate: '03.04.2028' },
  document: { date: '05.01.2027', version: '1' },
  signatures: [
    { name: 'Beat Beispiel', side: 'ours', pattern: '' },
    { name: 'Anna Muster', side: 'theirs', pattern: '' },
  ],
};

/**
 * The data of a preview. A template with fields gets example answers and example standard values, and the sample data
 * on top of them. Without fields it is the sample data alone. Sample data that cannot be read counts as empty.
 */
export function previewPayload(fields: Field[] | undefined, sampleData: string, language: string): Record<string, unknown> {
  const sample = parseObject(sampleData);
  if (!fields?.length) return sample;

  const country = getCountryName('CH', language);
  const examples: Record<string, unknown> = {
    ...printAnswers(fields, exampleAnswers(fields), {
      categoryLabel: (_name, value) => value,
      countryName: (code) => getCountryName(code, language) || code,
    }),
    ...EXAMPLE_STANDARD_VALUES,
    recipient: { ...EXAMPLE_STANDARD_VALUES.recipient, country },
    sender: { ...EXAMPLE_STANDARD_VALUES.sender, country },
  };
  const merged = Object.entries(sample).map(([name, value]) =>
    [name, isPlainObject(value) && isPlainObject(examples[name]) ? { ...examples[name], ...value } : value]);
  return { ...examples, ...Object.fromEntries(merged) };
}

function parseObject(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
