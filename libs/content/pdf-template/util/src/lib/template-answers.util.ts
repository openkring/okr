// libs/content/pdf-template/util/src/lib/template-answers.util.ts
// Checks, prints and carries over the answers to the form fields of a template (spec 1.246). Shared by the wizard
// and the Cloud Functions, where `raw` is untrusted. Pure: no clock (the caller passes `today`), no I/O.
import { defaultFor, fieldErrors, isDisplayField, isInputField, isModelSelectField, validatorsFor } from '@okr/forms-util';
import { OTHER_OPTION_VALUE, type Field } from '@okr/shared-models';
import {
  classifyStoreDate, convertDateFormatToString, DateFormat, FORM_OTHER_TEXT_MAX, getCountryName, getVisibleFieldIds,
  isRenderableStoreDate, modelSelectKeyOf,
} from '@okr/shared-util-core';
import { TEMPLATE_FIELD_TYPES } from './template-fields.util';

/** The answers by field key; a picker also has `<key>Key`, a category with free text `<key>Other`. */
export type Answers = Record<string, unknown>;

export interface AnswerCheck {
  /** the valid answers of the visible fields; an unanswered field is absent */
  answers: Answers;
  /** the keys with a missing or invalid answer, in the order of the fields */
  invalidKeys: string[];
}

export interface PrintLookups {
  categoryLabel(categoryName: string, value: string): string;
  countryName(code: string): string;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const COUNTRY_CODE = /^[A-Z]{2}$/;

/**
 * Checks the answers with the validators of the form. A hidden field does not count, and a key that belongs to no
 * field is dropped. Whether a category value or a picked record exists is not known here: the caller checks that.
 */
export function checkAnswers(fields: Field[], raw: unknown, today: string): AnswerCheck {
  const source = toAnswers(raw);
  const values = Object.fromEntries(
    fields.filter(isTemplateInput).map((field) => [field.key, typedValue(field, ownValue(source, field.key))]),
  );
  const visible = getVisibleFieldIds(fields, values, today);
  return collectAnswers(fields, source, (field) => visible.has(field.id));
}

/**
 * The value to print for every input field, answered or not, so that no placeholder is missing. The values are plain
 * text, numbers and booleans, and are not escaped.
 */
export function printAnswers(fields: Field[], answers: Answers, lookups: PrintLookups): Answers {
  const source = toAnswers(answers);
  return Object.fromEntries(
    fields.filter((field) => isInputField(field)).map((field) => [field.key, printValue(field, fields, source, lookups)]),
  );
}

/** The answers that still fit the fields of another version of the template. */
export function carryOverAnswers(fields: Field[], previous: Answers): Answers {
  return collectAnswers(fields, toAnswers(previous), isTemplateInput).answers;
}

/**
 * Example answers by type, within the limits of each field, for the preview. They pass `checkAnswers`, except for a
 * text field with a `pattern`: no text can be derived from that.
 */
export function exampleAnswers(fields: Field[]): Answers {
  return Object.fromEntries(fields.filter(isTemplateInput).map((field) => [field.key, exampleValue(field)]));
}

// ──────────────────────────────────────────
// Reading
// ──────────────────────────────────────────

function isTemplateInput(field: Field): boolean {
  return isInputField(field) && TEMPLATE_FIELD_TYPES.includes(field.type);
}

function toAnswers(raw: unknown): Answers {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as Answers : {};
}

/** Own properties only: `constructor` and the like are not answers. */
function ownValue(source: Answers, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** The value when it has the type and the format of the field, otherwise undefined. The validators of the form do not check this. */
function typedValue(field: Field, value: unknown): string | number | boolean | string[] | undefined {
  if (field.type === 'checkbox') return typeof value === 'boolean' ? value : undefined;
  if (field.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    return field.integer && !Number.isInteger(value) ? undefined : value;
  }
  if (field.type === 'category' && field.display === 'checkboxes') {
    return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;
  switch (field.type) {
    case 'date': return classifyStoreDate(value) === 'full' && isRenderableStoreDate(value) ? value : undefined;
    case 'time': return TIME.test(value) ? value : undefined;
    case 'country': return COUNTRY_CODE.test(value) && getCountryName(value, 'en') !== '' ? value : undefined;
    default: return value;
  }
}

/** The valid answers of the included fields, with `<key>Key` and `<key>Other`, and the keys that are not valid. */
function collectAnswers(fields: Field[], source: Answers, isIncluded: (field: Field) => boolean): AnswerCheck {
  const answers: [string, unknown][] = [];
  const invalidKeys = new Set<string>();

  for (const field of fields) {
    if (isDisplayField(field.type) || !isIncluded(field)) continue;
    if (!isTemplateInput(field)) {
      invalidKeys.add(field.key);
      continue;
    }
    const raw = ownValue(source, field.key);
    const isAnswered = !isEmpty(raw);
    // an unanswered field is checked with the value it has in the form
    const value = isAnswered ? typedValue(field, raw) : defaultFor(field);
    if (value === undefined || fieldErrors(validatorsFor(field), value)) {
      invalidKeys.add(field.key);
      continue;
    }
    if (!isAnswered || (Array.isArray(value) && value.length === 0)) continue;
    answers.push([field.key, value]);

    if (isModelSelectField(field) && !isFieldKey(fields, modelSelectKeyOf(field))) {
      const pickedKey = ownValue(source, modelSelectKeyOf(field));
      if (typeof pickedKey === 'string' && pickedKey !== '') answers.push([modelSelectKeyOf(field), pickedKey]);
      else if (!isEmpty(pickedKey)) invalidKeys.add(modelSelectKeyOf(field));
    }
    if (offersOther(field, fields) && [value].flat().includes(OTHER_OPTION_VALUE)) {
      const other = ownValue(source, otherKeyOf(field));
      if (typeof other === 'string' && other.trim() !== '' && other.length <= FORM_OTHER_TEXT_MAX) answers.push([otherKeyOf(field), other]);
      else invalidKeys.add(otherKeyOf(field));
    }
  }
  return { answers: Object.fromEntries(answers), invalidKeys: [...invalidKeys] };
}

function isFieldKey(fields: Field[], key: string): boolean {
  return fields.some((field) => field.key === key && isInputField(field));
}

function otherKeyOf(field: Field): string {
  return `${field.key}Other`;
}

/** The category takes a free text. Not when another field has the key of that text: its answer is something else. */
function offersOther(field: Field, fields: Field[]): boolean {
  return field.type === 'category' && field.allowOther === true && !isFieldKey(fields, otherKeyOf(field));
}

// ──────────────────────────────────────────
// Printing
// ──────────────────────────────────────────

function printValue(field: Field, fields: Field[], source: Answers, lookups: PrintLookups): string | number | boolean {
  const raw = ownValue(source, field.key);
  const value = isTemplateInput(field) && !isEmpty(raw) ? typedValue(field, raw) : undefined;
  if (value === undefined) return field.type === 'checkbox' ? false : '';

  if (field.type === 'category') {
    const other = ownValue(source, otherKeyOf(field));
    const otherText = typeof other === 'string' ? other : '';
    return [value].flat()
      .map((item) => offersOther(field, fields) && item === OTHER_OPTION_VALUE ? otherText : lookups.categoryLabel(field.categoryName, String(item)))
      .filter((label) => label !== '')
      .join(', ');
  }
  if (typeof value !== 'string') return Array.isArray(value) ? value.join(', ') : value;
  if (field.type === 'date') return convertDateFormatToString(value, DateFormat.StoreDate, DateFormat.ViewDate);
  if (field.type === 'country') return lookups.countryName(value);
  return value;
}

// ──────────────────────────────────────────
// Examples
// ──────────────────────────────────────────

function exampleValue(field: Field): unknown {
  const name = field.label || field.key;
  switch (field.type) {
    case 'text': return name.padEnd(field.minLength ?? 0, ` ${name}`).slice(0, field.maxLength || undefined);
    case 'number': return exampleNumber(field.min, field.max, field.integer);
    // day and month differ and are both 12 or below, so that a preview shows when they are swapped
    case 'date': return clamp('20270201', field.min || undefined, field.max || undefined);
    case 'time': return '14:30';
    case 'checkbox': return true;
    case 'category': return field.display === 'checkboxes' ? [name] : name;
    case 'email': return 'anna.muster@example.com';
    case 'phone': return '+41 44 668 18 00';
    case 'iban': return exampleIban(field);
    case 'country': return 'CH';
    case 'person': return 'Anna Muster';
    case 'org': return 'Muster AG';
    default: return name.slice(0, FORM_OTHER_TEXT_MAX);
  }
}

function exampleNumber(min?: number, max?: number, integer?: boolean): number {
  return integer
    ? clamp(1000, min === undefined ? undefined : Math.ceil(min), max === undefined ? undefined : Math.floor(max))
    : clamp(1000, min, max);
}

function clamp<T extends string | number>(value: T, min?: T, max?: T): T {
  if (min !== undefined && value < min) return min;
  return max !== undefined && value > max ? max : value;
}

/** An IBAN of an allowed country: of the possible check digits, the form accepts exactly one pair. */
function exampleIban(field: Field & { type: 'iban' }): string | undefined {
  const allowed = field.countryWhitelist ?? [];
  const country = allowed.length === 0 || allowed.includes('CH') ? 'CH' : allowed[0];
  return Array.from({ length: 97 }, (_, i) => `${country}${String(i + 2).padStart(2, '0')}00762011623852957`)
    .find((iban) => !fieldErrors(validatorsFor(field), iban));
}
