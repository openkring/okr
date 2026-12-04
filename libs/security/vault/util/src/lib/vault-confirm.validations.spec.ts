import { describe, expect, it } from 'vitest';

import { newVaultConfirmFormModel, vaultConfirmValidations } from './vault-confirm.validations';

describe('vaultConfirmValidations', () => {
  it('known keys: valid without the checkbox', () => {
    expect(vaultConfirmValidations(newVaultConfirmFormModel('Anna', true, false)).isValid()).toBe(true);
  });
  it('new keys: needs «Ich habe den Code verglichen» and a computed fingerprint', () => {
    const m = newVaultConfirmFormModel('Anna', true, true, '12345 67890 12345 67890 12345 67890');
    expect(vaultConfirmValidations(m).hasErrors('compared')).toBe(true);
    expect(vaultConfirmValidations({ ...m, compared: true }).isValid()).toBe(true);
    expect(vaultConfirmValidations({ ...m, compared: true, fingerprint: '' }).hasErrors('fingerprint')).toBe(true);
  });
  it('no account keys yet: never valid', () => {
    expect(vaultConfirmValidations(newVaultConfirmFormModel('Anna', false, false)).hasErrors('hasKeys')).toBe(true);
  });
});
