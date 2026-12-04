import { enforce, omitWhen, staticSuite, test } from 'vest';

import { MIN_VAULT_PASSWORD, passwordStrength } from './keys/password-strength';
import { PFX } from './vault-i18n';
import { MAX_VAULT_PASSWORD, MIN_VAULT_PASSWORD_STRENGTH } from './vault-setup.validations';

/** «Tresor-Passwort ändern» (spec 1.196 §5.2, §10.1): the new password, typed twice. */
export interface VaultPasswordFormModel {
  password: string;
  password2: string;
}

export function newVaultPasswordFormModel(): VaultPasswordFormModel {
  return { password: '', password2: '' };
}

/** The same rules as the setup's password step: at least 12 characters, not easy to guess, typed twice alike. */
export const vaultPasswordValidations = staticSuite((model: VaultPasswordFormModel) => {
  test('password', PFX + 'validation.passwordShort', () => {
    enforce(model.password ?? '').longerThanOrEquals(MIN_VAULT_PASSWORD);
  });
  test('password', PFX + 'validation.passwordLong', () => {
    enforce(model.password ?? '').shorterThanOrEquals(MAX_VAULT_PASSWORD);
  });
  omitWhen((model.password ?? '').length < MIN_VAULT_PASSWORD, () => {
    test('password', PFX + 'validation.passwordWeak', () => {
      enforce(passwordStrength(model.password)).greaterThanOrEquals(MIN_VAULT_PASSWORD_STRENGTH);
    });
  });
  test('password2', PFX + 'validation.passwordMismatch', () => {
    enforce(model.password2 ?? '').equals(model.password ?? '');
  });
});
