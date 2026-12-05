import { VAULT_MAX_CUSTOM_FIELDS, VaultItemFormModel } from '../vault-item.validations';
import { CustomField } from './item-types';

function withCustom(m: VaultItemFormModel, custom: CustomField[]): VaultItemFormModel {
  return { ...m, custom };
}

function patchAt(m: VaultItemFormModel, index: number, patch: Partial<CustomField>): VaultItemFormModel {
  const list = m.custom ?? [];
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return m;
  return withCustom(m, list.map((c, i) => (i === index ? { ...c, ...patch } : c)));
}

/** Appends an empty custom field; a no-op once the entry holds the maximum. Never mutates. */
export function addCustomField(m: VaultItemFormModel, concealed = false): VaultItemFormModel {
  const list = m.custom ?? [];
  if (list.length >= VAULT_MAX_CUSTOM_FIELDS) return m;
  return withCustom(m, [...list, { label: '', value: '', concealed }]);
}

export function renameCustomField(m: VaultItemFormModel, index: number, label: string): VaultItemFormModel {
  return patchAt(m, index, { label });
}

export function setCustomFieldValue(m: VaultItemFormModel, index: number, value: string): VaultItemFormModel {
  return patchAt(m, index, { value });
}

export function setCustomFieldConcealed(m: VaultItemFormModel, index: number, concealed: boolean): VaultItemFormModel {
  return patchAt(m, index, { concealed });
}

export function removeCustomField(m: VaultItemFormModel, index: number): VaultItemFormModel {
  const list = m.custom ?? [];
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return m;
  return withCustom(m, list.filter((_, i) => i !== index));
}
