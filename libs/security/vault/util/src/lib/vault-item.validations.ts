import { enforce, omitWhen, staticSuite, test, warn } from 'vest';
import { DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { stringValidations } from '@okr/shared-util-core';

import { PFX } from './vault-i18n';
import { VAULT_FILE_PLAINTEXT_MAX_BYTES } from './vault/files';
import { ITEM_FIELDS, VaultItemPayload } from './vault/item-types';

// Vest messages are i18n keys: okr-error-note resolves any message starting with '@'.

/** Title of an item: free text, mandatory. */
export const VAULT_TITLE_LENGTH = 200;
/** One field value of an item (a note's text included). */
export const VAULT_FIELD_LENGTH = 10_000;
/** Label of a custom field. */
export const VAULT_CUSTOM_LABEL_LENGTH = 40;
/** Custom fields per entry. */
export const VAULT_MAX_CUSTOM_FIELDS = 20;

/**
 * The edit form's model: the payload plus, for a document, the file the member just picked. The file is
 * encrypted and uploaded by the store on save; it never enters the encrypted payload itself.
 */
export interface VaultItemFormModel extends VaultItemPayload {
  upload?: File;
}

export function newVaultItemFormModel(type: VaultItemPayload['type']): VaultItemFormModel {
  return {
    title: '',
    type,
    favorite: false,
    tags: [],
    notes: '',
    fields: Object.fromEntries(ITEM_FIELDS[type].map((f) => [f.key, ''])),
    custom: [],
  };
}

/** Luhn check of a card number (spaces and dashes ignored); false for anything that is not 12–19 digits. */
export function isLuhnValid(input: string): boolean {
  const digits = (input ?? '').replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** A card number worth a warning: something was typed and it fails the Luhn check. Never blocks saving. */
export function cardNumberLooksWrong(number: string | undefined): boolean {
  return !!number?.trim() && !isLuhnValid(number);
}

export const vaultItemValidations = staticSuite((model: VaultItemFormModel) => {
  stringValidations('title', model.title, VAULT_TITLE_LENGTH, 0, true);
  stringValidations('notes', model.notes, DESCRIPTION_LENGTH);
  for (const f of ITEM_FIELDS[model.type] ?? []) {
    stringValidations(`fields.${f.key}`, model.fields?.[f.key] ?? '', VAULT_FIELD_LENGTH);
  }

  // editable custom fields: at most 20, each with a label (≤ 40) and a value (≤ field length)
  test('custom', PFX + 'validation.customTooMany', () => {
    enforce((model.custom ?? []).length).lessThanOrEquals(VAULT_MAX_CUSTOM_FIELDS);
  });
  (model.custom ?? []).forEach((c, i) => {
    // not mandatory in stringValidations: that would file the generic 'required'; the friendly key is ours
    stringValidations(`custom.${i}.label`, c.label, VAULT_CUSTOM_LABEL_LENGTH);
    test(`custom.${i}.label`, PFX + 'validation.customLabelRequired', () => {
      enforce(!!c.label?.trim()).isTruthy();
    });
    stringValidations(`custom.${i}.value`, c.value, VAULT_FIELD_LENGTH);
  });

  // a card number that fails Luhn is only a warning (typos happen, odd cards exist): it never blocks
  omitWhen(model.type !== 'creditCard' || !model.fields?.['number']?.trim(), () => {
    test('fields.number', PFX + 'validation.cardNumber', () => {
      warn();
      enforce(isLuhnValid(model.fields['number'])).isTruthy();
    });
  });

  // a document needs a file, and a picked file is refused BEFORE anything is encrypted
  omitWhen(model.type !== 'document', () => {
    test('file', PFX + 'validation.fileRequired', () => {
      enforce(!!model.file || !!model.upload).isTruthy();
    });
    test('file', PFX + 'validation.fileTooLarge', () => {
      enforce(model.upload?.size ?? 0).lessThanOrEquals(VAULT_FILE_PLAINTEXT_MAX_BYTES);
    });
  });
});
