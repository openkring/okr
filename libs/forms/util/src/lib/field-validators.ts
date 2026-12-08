import { AbstractControl, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';
import { parsePhoneNumber } from 'libphonenumber-js';
import { Field } from '@okr/shared-models';
import { FORM_OTHER_TEXT_MAX, isBlankAhv, isSsnField, normalizeAhv } from '@okr/shared-util-core';
import { isDisplayField, isKnownFieldType } from './field-kind';

export function validatorsFor(field: Field): ValidatorFn[] {
  const fns: ValidatorFn[] = [];
  // a field of a retired type (archived definition) is not rendered, so it must not be required
  if (isDisplayField(field.type) || !isKnownFieldType(field.type)) return fns;
  // an AHV number — an `ssn` field, or a legacy text field keyed ssnId — is checked like the server does
  if (isSsnField(field)) {
    if (field.required) fns.push(ssnRequiredValidator);
    fns.push(ssnValidator);
    return fns;
  }
  // A single checkbox needs `requiredTrue`: Angular's `required` treats `false` as a present value
  // (it only rejects null/undefined/empty string/empty array), so an unticked required consent box
  // would pass client validation and only be refused server-side. A category field shown as checkboxes
  // keeps `required` — there the value is an array and "at least one" is the right rule.
  if (field.required) {
    fns.push(field.type === 'checkbox' ? Validators.requiredTrue : Validators.required);
  }

  switch (field.type) {
    case 'text':
      if (field.minLength) fns.push(Validators.minLength(field.minLength));
      if (field.maxLength) fns.push(Validators.maxLength(field.maxLength));
      if (field.pattern) fns.push(Validators.pattern(field.pattern));
      break;
    case 'email':
      fns.push(Validators.email);
      break;
    case 'number':
      if (field.min !== undefined) fns.push(Validators.min(field.min));
      if (field.max !== undefined) fns.push(Validators.max(field.max));
      break;
    case 'phone':
      fns.push(phoneValidator(field.region));
      break;
    case 'iban':
      fns.push(ibanValidator(field.countryWhitelist));
      break;
    case 'password':
      if (field.minLength) fns.push(Validators.minLength(field.minLength));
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
      fns.push(Validators.maxLength(FORM_OTHER_TEXT_MAX));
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

function phoneValidator(region?: string): ValidatorFn {
  return (ctrl: AbstractControl): ValidationErrors | null => {
    const val = ctrl.value as string;
    if (!val) return null;
    try {
      const parsed = parsePhoneNumber(val, (region ?? 'CH') as Parameters<typeof parsePhoneNumber>[1]);
      return parsed.isValid() ? null : { phone: true };
    } catch {
      return { phone: true };
    }
  };
}

function ibanValidator(countryWhitelist?: string[]): ValidatorFn {
  return (ctrl: AbstractControl): ValidationErrors | null => {
    const raw = (ctrl.value as string)?.replace(/\s/g, '').toUpperCase();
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
function ssnValidator(ctrl: AbstractControl): ValidationErrors | null {
  return normalizeAhv(ctrl.value) === undefined ? { ssn: true } : null;
}

/** An AHV field's mask leaves '756.' behind when it is cleared: `required` would count that as an answer. */
function ssnRequiredValidator(ctrl: AbstractControl): ValidationErrors | null {
  const value = ctrl.value;
  const blank = value === undefined || value === null || ((typeof value === 'string' || typeof value === 'number') && isBlankAhv(value));
  return blank ? { required: true } : null;
}

function passwordComplexityValidator(field: { requireUppercase?: boolean; requireNumber?: boolean; requireSymbol?: boolean }): ValidatorFn {
  return (ctrl: AbstractControl): ValidationErrors | null => {
    const val = ctrl.value as string;
    if (!val) return null;
    const errors: ValidationErrors = {};
    if (field.requireUppercase && !/[A-Z]/.test(val)) errors['passwordUppercase'] = true;
    if (field.requireNumber && !/[0-9]/.test(val)) errors['passwordNumber'] = true;
    if (field.requireSymbol && !/[^A-Za-z0-9]/.test(val)) errors['passwordSymbol'] = true;
    return Object.keys(errors).length ? errors : null;
  };
}

function minDateValidator(min: string): ValidatorFn {
  return (ctrl: AbstractControl): ValidationErrors | null => {
    const val = ctrl.value as string;
    if (!val) return null;
    return val >= min ? null : { minDate: { min, actual: val } };
  };
}

function maxDateValidator(max: string): ValidatorFn {
  return (ctrl: AbstractControl): ValidationErrors | null => {
    const val = ctrl.value as string;
    if (!val) return null;
    return val <= max ? null : { maxDate: { max, actual: val } };
  };
}
