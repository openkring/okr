import { parsePhoneNumber } from 'libphonenumber-js';
import { Field } from '@okr/shared-models';
import { FORM_OTHER_TEXT_MAX, isBlankAhv, isSsnField, normalizeAhv } from '@okr/shared-util-core';
import { isDisplayField, isKnownFieldType } from './field-kind';

/**
 * The errors of one answer, by error key (`required`, `minlength`, `phone` …) — the same keys and
 * shapes Angular's reactive `Validators` produced, so the error notes did not change when the
 * form renderer moved to Signal Forms. Pure functions: no `@angular/forms` in this lib.
 */
export type FieldErrors = Record<string, unknown>;
export type FieldValidator = (value: unknown) => FieldErrors | null;

/** Runs the validators of one answer and merges their errors; null when it passes all of them. */
export function fieldErrors(validators: readonly FieldValidator[], value: unknown): FieldErrors | null {
  let errors: FieldErrors | null = null;
  for (const validator of validators) {
    const result = validator(value);
    if (result) errors = { ...(errors ?? {}), ...result };
  }
  return errors;
}

export function validatorsFor(field: Field): FieldValidator[] {
  const fns: FieldValidator[] = [];
  // a field of a retired type (archived definition) is not rendered, so it must not be required
  if (isDisplayField(field.type) || !isKnownFieldType(field.type)) return fns;
  // an AHV number — an `ssn` field, or a legacy text field keyed ssnId — is checked like the server does
  if (isSsnField(field)) {
    if (field.required) fns.push(ssnRequiredValidator);
    fns.push(ssnValidator);
    return fns;
  }
  // A single checkbox needs `requiredTrue`: `required` treats `false` as a present value
  // (it only rejects null/undefined/empty string/empty array), so an unticked required consent box
  // would pass client validation and only be refused server-side. A category field shown as checkboxes
  // keeps `required` — there the value is an array and "at least one" is the right rule.
  if (field.required) {
    fns.push(field.type === 'checkbox' ? requiredTrue : required);
  }

  switch (field.type) {
    case 'text':
      if (field.minLength) fns.push(minLength(field.minLength));
      if (field.maxLength) fns.push(maxLength(field.maxLength));
      if (field.pattern) fns.push(pattern(field.pattern));
      break;
    case 'email':
      fns.push(email);
      break;
    case 'number':
      if (field.min !== undefined) fns.push(min(field.min));
      if (field.max !== undefined) fns.push(max(field.max));
      break;
    case 'phone':
      fns.push(phoneValidator(field.region));
      break;
    case 'iban':
      fns.push(ibanValidator(field.countryWhitelist));
      break;
    case 'password':
      if (field.minLength) fns.push(minLength(field.minLength));
      fns.push(passwordComplexityValidator(field));
      break;
    case 'date':
      if (field.min) fns.push(minDateValidator(field.min));
      if (field.max) fns.push(maxDateValidator(field.max));
      break;
    case 'person':
    case 'org':
    case 'resource':
      // the name, typed or picked: the server refuses a longer one
      fns.push(maxLength(FORM_OTHER_TEXT_MAX));
      break;
    case 'rating':
      break;
  }
  return fns;
}

export function defaultFor(field: Field): unknown {
  switch (field.type) {
    case 'checkbox': return false;
    case 'category': return field.display === 'checkboxes' ? [] : '';
    case 'number': return null;
    case 'rating': return null;
    default: return '';
  }
}

function phoneValidator(region?: string): FieldValidator {
  return (value: unknown): FieldErrors | null => {
    const val = value as string;
    if (!val) return null;
    try {
      const parsed = parsePhoneNumber(val, (region ?? 'CH') as Parameters<typeof parsePhoneNumber>[1]);
      return parsed.isValid() ? null : { phone: true };
    } catch {
      return { phone: true };
    }
  };
}

function ibanValidator(countryWhitelist?: string[]): FieldValidator {
  return (value: unknown): FieldErrors | null => {
    const raw = (value as string)?.replace(/\s/g, '').toUpperCase();
    if (!raw) return null;
    if (countryWhitelist?.length && !countryWhitelist.includes(raw.substring(0, 2))) {
      return { ibanCountry: true };
    }
    return isValidIban(raw) ? null : { iban: true };
  };
}

function isValidIban(iban: string): boolean {
  if (iban.length < 15 || iban.length > 34) return false;
  const rearranged = iban.substring(4) + iban.substring(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, ch => String(ch.charCodeAt(0) - 55));
  let remainder = 0;
  for (const ch of numeric) {
    remainder = (remainder * 10 + parseInt(ch, 10)) % 97;
  }
  return remainder === 1;
}

/** A Swiss AHV number: 756, 13 digits, EAN-13 check digit — the same check as the person form (checkAhv). */
function ssnValidator(value: unknown): FieldErrors | null {
  return normalizeAhv(value) === undefined ? { ssn: true } : null;
}

/** An AHV field's mask leaves '756.' behind when it is cleared: `required` would count that as an answer. */
function ssnRequiredValidator(value: unknown): FieldErrors | null {
  const blank = value === undefined || value === null || ((typeof value === 'string' || typeof value === 'number') && isBlankAhv(value));
  return blank ? { required: true } : null;
}

function passwordComplexityValidator(field: { requireUppercase?: boolean; requireNumber?: boolean; requireSymbol?: boolean }): FieldValidator {
  return (value: unknown): FieldErrors | null => {
    const val = value as string;
    if (!val) return null;
    const errors: FieldErrors = {};
    if (field.requireUppercase && !/[A-Z]/.test(val)) errors['passwordUppercase'] = true;
    if (field.requireNumber && !/[0-9]/.test(val)) errors['passwordNumber'] = true;
    if (field.requireSymbol && !/[^A-Za-z0-9]/.test(val)) errors['passwordSymbol'] = true;
    return Object.keys(errors).length ? errors : null;
  };
}

function minDateValidator(min: string): FieldValidator {
  return (value: unknown): FieldErrors | null => {
    const val = value as string;
    if (!val) return null;
    return val >= min ? null : { minDate: { min, actual: val } };
  };
}

function maxDateValidator(max: string): FieldValidator {
  return (value: unknown): FieldErrors | null => {
    const val = value as string;
    if (!val) return null;
    return val <= max ? null : { maxDate: { max, actual: val } };
  };
}

// ---- the built-in rules, as Angular's reactive `Validators` implemented them (same keys, same edge cases) ----

const EMAIL_REGEXP = /^(?=.{1,254}$)(?=.{1,64}@)[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function lengthOrSize(value: unknown): number | null {
  if (Array.isArray(value) || typeof value === 'string') return value.length;
  if (value instanceof Set) return value.size;
  return null;
}

function isEmptyInputValue(value: unknown): boolean {
  return value == null || lengthOrSize(value) === 0;
}

/** null, undefined, '' and [] are missing; `false` and 0 are answers */
function required(value: unknown): FieldErrors | null {
  return isEmptyInputValue(value) ? { required: true } : null;
}

/** only `true` passes — a required single checkbox */
function requiredTrue(value: unknown): FieldErrors | null {
  return value === true ? null : { required: true };
}

function email(value: unknown): FieldErrors | null {
  if (isEmptyInputValue(value)) return null;
  return EMAIL_REGEXP.test(value as string) ? null : { email: true };
}

function minLength(requiredLength: number): FieldValidator {
  return (value: unknown) => {
    const length = lengthOrSize(value);
    if (length === null || length === 0) return null;
    return length < requiredLength ? { minlength: { requiredLength, actualLength: length } } : null;
  };
}

function maxLength(requiredLength: number): FieldValidator {
  return (value: unknown) => {
    const length = lengthOrSize(value);
    return length !== null && length > requiredLength ? { maxlength: { requiredLength, actualLength: length } } : null;
  };
}

/** a string pattern must match the whole value: anchored with ^…$ unless it already is */
function pattern(source: string): FieldValidator {
  if (!source) return () => null;
  const requiredPattern = (source.startsWith('^') ? '' : '^') + source + (source.endsWith('$') ? '' : '$');
  const regex = new RegExp(requiredPattern);
  return (value: unknown) => {
    if (isEmptyInputValue(value)) return null;
    return regex.test(value as string) ? null : { pattern: { requiredPattern, actualValue: value } };
  };
}

function min(limit: number): FieldValidator {
  return (value: unknown) => {
    if (value == null || limit == null) return null;
    const actual = parseFloat(value as string);
    return !isNaN(actual) && actual < limit ? { min: { min: limit, actual: value } } : null;
  };
}

function max(limit: number): FieldValidator {
  return (value: unknown) => {
    if (value == null || limit == null) return null;
    const actual = parseFloat(value as string);
    return !isNaN(actual) && actual > limit ? { max: { max: limit, actual: value } } : null;
  };
}
