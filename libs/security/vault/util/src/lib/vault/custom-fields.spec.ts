import { describe, expect, it } from 'vitest';

import { newVaultItemFormModel, vaultItemValidations } from '../vault-item.validations';
import { addCustomField, removeCustomField, renameCustomField, setCustomFieldConcealed, setCustomFieldValue } from './custom-fields';

describe('custom fields', () => {
  it('addCustomField stops at 20', () => {
    let m = newVaultItemFormModel('login');
    for (let i = 0; i < 25; i++) m = addCustomField(m);
    expect(m.custom).toHaveLength(20);
  });
  it('addCustomField can add a concealed field', () => {
    expect(addCustomField(newVaultItemFormModel('note'), true).custom[0].concealed).toBe(true);
  });
  it('rename / value / conceal / remove act on one index and never mutate', () => {
    const m0 = addCustomField(addCustomField(newVaultItemFormModel('note')));
    const before = structuredClone(m0);
    expect(renameCustomField(m0, 1, 'PIN').custom.map((c) => c.label)).toEqual(['', 'PIN']);
    expect(setCustomFieldValue(m0, 0, '1234').custom[0].value).toBe('1234');
    expect(setCustomFieldConcealed(m0, 1, true).custom.map((c) => c.concealed)).toEqual([false, true]);
    expect(removeCustomField(renameCustomField(m0, 1, 'PIN'), 0).custom.map((c) => c.label)).toEqual(['PIN']);
    expect(renameCustomField(m0, 5, 'x')).toEqual(m0);
    expect(m0).toEqual(before);
  });
  it('label of 41 characters and an empty label are errors', () => {
    const m = renameCustomField(addCustomField(newVaultItemFormModel('note')), 0, 'x'.repeat(41));
    expect(vaultItemValidations(m).hasErrors('custom.0.label')).toBe(true);
    expect(vaultItemValidations(renameCustomField(m, 0, '')).hasErrors('custom.0.label')).toBe(true);
    expect(vaultItemValidations(renameCustomField(m, 0, 'x'.repeat(40))).hasErrors('custom.0.label')).toBe(false);
  });
  it('21 custom fields is an error on custom, 20 is not', () => {
    const field = { label: 'L', value: '', concealed: false };
    const m = newVaultItemFormModel('note');
    expect(vaultItemValidations({ ...m, custom: Array.from({ length: 21 }, () => field) }).hasErrors('custom')).toBe(true);
    expect(vaultItemValidations({ ...m, custom: Array.from({ length: 20 }, () => field) }).hasErrors('custom')).toBe(false);
  });
});
