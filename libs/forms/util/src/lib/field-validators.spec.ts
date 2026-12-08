import { describe, expect, it } from 'vitest';
import { FormControl } from '@angular/forms';
import { CategoryField, CheckboxField, Field, SsnField, TextField } from '@okr/shared-models';
import { defaultFor, validatorsFor } from './field-validators';

const base = { id: '1', key: 'consent', label: 'Einwilligung', required: true, width: 'full' as const, order: 1 };

function validate(field: Field, value: unknown): boolean {
  const control = new FormControl(value, validatorsFor(field));
  return control.valid;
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
