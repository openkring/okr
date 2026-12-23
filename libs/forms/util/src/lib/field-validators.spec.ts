import { describe, expect, it } from 'vitest';
import { CategoryField, CheckboxField, EmailField, Field, NumberField, SsnField, TextField } from '@okr/shared-models';
import { defaultFor, fieldErrors, validatorsFor } from './field-validators';

const base = { id: '1', key: 'consent', label: 'Einwilligung', required: true, width: 'full' as const, order: 1 };

function validate(field: Field, value: unknown): boolean {
  return fieldErrors(validatorsFor(field), value) === null;
}

describe('validatorsFor — required checkbox', () => {
  const consent: CheckboxField = { ...base, type: 'checkbox' };

  // C5 §4: the consent box on the prospect signup. `Validators.required` would accept `false`
  // (it only rejects null/undefined/empty string/empty array), letting an unticked box through
  // to a server that refuses it — a submit button that fails for no visible reason.
  it('refuses an unticked single checkbox', () => {
    expect(validate(consent, false)).toBe(false);
    expect(validate(consent, true)).toBe(true);
  });

  it('ignores a field of a retired type (archived definition): required does not block the form', () => {
    const retired = { ...base, type: 'radio', options: [{ label: 'A', value: 'a' }] } as unknown as Field;
    expect(validatorsFor(retired)).toEqual([]);
    expect(validate(retired, '')).toBe(true);
    expect(defaultFor(retired)).toBe('');
  });

  it('leaves an optional checkbox alone', () => {
    expect(validate({ ...consent, required: false }, false)).toBe(true);
  });
});

describe('validatorsFor — AHV number (ssn)', () => {
  const ssn: SsnField = { ...base, key: 'ssnId', label: 'AHV-Nummer', type: 'ssn' };

  it('accepts a valid number in either notation', () => {
    expect(validate(ssn, '756.1234.5678.97')).toBe(true);
    expect(validate(ssn, '7560803581661')).toBe(true);
  });

  it('accepts a valid number whose check digit is 0', () => {
    expect(validate(ssn, '756.0000.0000.40')).toBe(true);
  });

  it('refuses a wrong check digit, an incomplete number and another country code', () => {
    expect(validate(ssn, '756.1234.5678.98')).toBe(false);
    expect(validate(ssn, '756.1234.5678.9')).toBe(false);
    expect(validate(ssn, '123.1234.5678.97')).toBe(false);
  });

  it('a required field reads the bare mask scaffolding as empty', () => {
    expect(validate(ssn, '756.')).toBe(false);
    expect(validate(ssn, '')).toBe(false);
  });

  it('an optional field may stay empty, also with the mask scaffolding', () => {
    const optional = { ...ssn, required: false };
    expect(validate(optional, '')).toBe(true);
    expect(validate(optional, '756.')).toBe(true);
    expect(validate(optional, '756.1234')).toBe(false);
  });
});

describe('validatorsFor — legacy text field keyed ssnId', () => {
  const legacy: TextField = { ...base, key: 'ssnId', label: 'AHV Nr.', type: 'text' };

  it('is checked like an ssn field', () => {
    expect(validate(legacy, '756.1234.5678.97')).toBe(true);
    expect(validate(legacy, '756.1234.5678.98')).toBe(false);
    expect(validate(legacy, '756.')).toBe(false);
    expect(validate({ ...legacy, required: false }, '')).toBe(true);
  });
});

describe('validatorsFor — category and country (spec 1.204)', () => {
  const checkboxes = { ...base, type: 'category', categoryName: 'contact_subject', display: 'checkboxes' } as CategoryField;

  it('a required checkboxes category needs at least one item and defaults to []', () => {
    expect(defaultFor(checkboxes)).toEqual([]);
    expect(validate(checkboxes, [])).toBe(false);
    expect(validate(checkboxes, ['a'])).toBe(true);
  });

  it('a select or radio category still defaults to an empty string', () => {
    expect(defaultFor({ ...checkboxes, display: 'radio' } as Field)).toBe('');
    expect(defaultFor({ ...checkboxes, display: undefined } as Field)).toBe('');
    expect(validate({ ...checkboxes, display: undefined } as Field, '')).toBe(false);
  });

  it('a required country behaves like a required text', () => {
    const country = { ...base, type: 'country' } as Field;
    expect(defaultFor(country)).toBe('');
    expect(validate(country, '')).toBe(false);
    expect(validate(country, 'CH')).toBe(true);
  });
});

// The renderer left reactive forms (2026-12): the built-in rules are now our own pure functions and
// must keep the keys and edge cases of Angular's `Validators`, which the error notes map to texts.
describe('validatorsFor — built-in rules keep the reactive Validators semantics', () => {
  const text: TextField = { ...base, key: 'name', label: 'Name', type: 'text', required: false };

  it('required: null, empty string and empty list are missing; false and 0 are answers', () => {
    const required = validatorsFor({ ...text, required: true });
    expect(fieldErrors(required, '')).toEqual({ required: true });
    expect(fieldErrors(required, null)).toEqual({ required: true });
    expect(fieldErrors(required, [])).toEqual({ required: true });
    expect(fieldErrors(required, 'x')).toBeNull();
    const number: NumberField = { ...base, key: 'n', label: 'N', type: 'number' };
    expect(fieldErrors(validatorsFor(number), 0)).toBeNull();
  });

  it('min/max length skip an empty value and report the lengths', () => {
    const v = validatorsFor({ ...text, minLength: 3, maxLength: 5 });
    expect(fieldErrors(v, '')).toBeNull();
    expect(fieldErrors(v, 'ab')).toEqual({ minlength: { requiredLength: 3, actualLength: 2 } });
    expect(fieldErrors(v, 'abcdef')).toEqual({ maxlength: { requiredLength: 5, actualLength: 6 } });
    expect(fieldErrors(v, 'abcd')).toBeNull();
  });

  it('a pattern must match the whole value', () => {
    const v = validatorsFor({ ...text, pattern: '[0-9]+' });
    expect(fieldErrors(v, '123')).toBeNull();
    expect(fieldErrors(v, '12a')).toEqual({ pattern: { requiredPattern: '^[0-9]+$', actualValue: '12a' } });
    expect(fieldErrors(v, '')).toBeNull();
  });

  it('email: empty passes, a malformed address does not', () => {
    const mail: EmailField = { ...base, key: 'email', label: 'E-Mail', type: 'email', required: false };
    expect(fieldErrors(validatorsFor(mail), '')).toBeNull();
    expect(fieldErrors(validatorsFor(mail), 'a@b.ch')).toBeNull();
    expect(fieldErrors(validatorsFor(mail), 'a@')).toEqual({ email: true });
  });

  it('min/max compare numbers and leave null alone', () => {
    const number: NumberField = { ...base, key: 'n', label: 'N', type: 'number', required: false, min: 1, max: 10 };
    const v = validatorsFor(number);
    expect(fieldErrors(v, null)).toBeNull();
    expect(fieldErrors(v, 0)).toEqual({ min: { min: 1, actual: 0 } });
    expect(fieldErrors(v, 11)).toEqual({ max: { max: 10, actual: 11 } });
    expect(fieldErrors(v, 5)).toBeNull();
  });
});
