import { describe, expect, it } from 'vitest';

import { newVaultPasswordFormModel, vaultPasswordValidations } from './vault-password.validations';

const STRONG = 'Kastanienbaum-Ruderboot-47';

describe('vaultPasswordValidations («Tresor-Passwort ändern»)', () => {
  it('an empty form is invalid', () => {
    expect(vaultPasswordValidations(newVaultPasswordFormModel()).isValid()).toBe(false);
  });
  it('a strong password typed twice alike is valid', () => {
    expect(vaultPasswordValidations({ password: STRONG, password2: STRONG }).isValid()).toBe(true);
  });
  it('refuses a short, a weak, a too long or a mismatched password', () => {
    expect(vaultPasswordValidations({ password: 'kurz', password2: 'kurz' }).hasErrors('password')).toBe(true);
    expect(vaultPasswordValidations({ password: 'aaaaaaaaaaaa', password2: 'aaaaaaaaaaaa' }).hasErrors('password')).toBe(true);
    const long = 'Ab1-'.repeat(65);
    expect(vaultPasswordValidations({ password: long, password2: long }).hasErrors('password')).toBe(true);
    expect(vaultPasswordValidations({ password: STRONG, password2: STRONG + 'x' }).hasErrors('password2')).toBe(true);
  });
});
