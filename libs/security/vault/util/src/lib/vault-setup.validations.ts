import { enforce, omitWhen, staticSuite, test } from 'vest';

import { MIN_VAULT_PASSWORD, passwordStrength } from './keys/password-strength';
import { normalizeRecoveryCode } from './keys/recovery-code';
import { PFX } from './vault-i18n';

/** How many characters of the recovery kit the member types back (§10.2). */
export const KIT_CHECK_COUNT = 4;
/** Characters of a normalized recovery code. */
const KIT_LENGTH = 26;
/** A vault password must reach this strength (0–4) besides the minimum length. */
export const MIN_VAULT_PASSWORD_STRENGTH = 2;
/** Longest vault password the form accepts (Argon2 hashes any length; this only bounds typing). */
export const MAX_VAULT_PASSWORD = 256;

/** The setup steps in order; the suite checks only the steps up to the current one. */
export type VaultSetupStep = 'promise' | 'password' | 'kit' | 'check';
const STEP_ORDER: VaultSetupStep[] = ['promise', 'password', 'kit', 'check'];

export interface VaultSetupFormModel {
  step: VaultSetupStep;
  promiseAccepted: boolean;
  password: string;
  password2: string;
  /** the generated recovery code (grouped), shown once */
  recoveryCode: string;
  /** 0-based positions in the normalized code the member must type back, chosen at random */
  kitPositions: number[];
  /** what the member typed, one character per position */
  kitAnswer: string[];
}

/** {@link KIT_CHECK_COUNT} distinct positions of the 26-character code, chosen at random, ascending. */
export function pickKitPositions(count = KIT_CHECK_COUNT, length = KIT_LENGTH): number[] {
  const all = Array.from({ length }, (_, i) => i);
  const buf = new Uint32Array(1);
  for (let i = all.length - 1; i > 0; i--) {
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, count).sort((a, b) => a - b);
}

/** Whether the typed characters equal the code at the given positions (case and blanks ignored). */
export function kitCheckMatches(recoveryCode: string, positions: number[], answer: string[]): boolean {
  const code = normalizeRecoveryCode(recoveryCode);
  if (!code || positions.length === 0 || answer.length !== positions.length) return false;
  return positions.every((p, i) => (answer[i] ?? '').trim().toUpperCase() === code[p]);
}

export function newVaultSetupFormModel(recoveryCode: string): VaultSetupFormModel {
  return {
    step: 'promise',
    promiseAccepted: false,
    password: '',
    password2: '',
    recoveryCode,
    kitPositions: pickKitPositions(),
    kitAnswer: Array.from({ length: KIT_CHECK_COUNT }, () => ''),
  };
}

const reached = (m: VaultSetupFormModel, step: VaultSetupStep) => STEP_ORDER.indexOf(m.step) >= STEP_ORDER.indexOf(step);

export const vaultSetupValidations = staticSuite((model: VaultSetupFormModel) => {
  test('promiseAccepted', PFX + 'validation.promise', () => {
    enforce(model.promiseAccepted).equals(true);
  });

  omitWhen(!reached(model, 'password'), () => {
    test('password', PFX + 'validation.passwordShort', () => {
      enforce(model.password ?? '').longerThanOrEquals(MIN_VAULT_PASSWORD);
    });
    test('password', 'tooLong', () => {
      enforce(model.password ?? '').shorterThanOrEquals(MAX_VAULT_PASSWORD);
    });
    omitWhen((model.password ?? '').length < MIN_VAULT_PASSWORD, () => {
      test('password', PFX + 'validation.passwordWeak', () => {
        enforce(passwordStrength(model.password)).greaterThanOrEquals(MIN_VAULT_PASSWORD_STRENGTH);
      });
    });
    test('password2', PFX + 'validation.passwordMismatch', () => {
      enforce(model.password2).equals(model.password);
    });
  });

  omitWhen(!reached(model, 'check'), () => {
    test('kitAnswer', PFX + 'validation.kitMismatch', () => {
      enforce(kitCheckMatches(model.recoveryCode, model.kitPositions, model.kitAnswer)).isTruthy();
    });
  });
});
