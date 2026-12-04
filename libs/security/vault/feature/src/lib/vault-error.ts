import type { VaultI18n } from '@okr/security-vault-util';

import type { VaultError } from './vault.store';

/**
 * The friendly text of every store error kind (Task 10 note: map EVERY kind). `satisfies` makes a new
 * kind without a text a compile error.
 */
export const VAULT_ERROR_I18N = {
  password: 'error_password',
  noKeys: 'error_noKeys',
  noMethod: 'error_noMethod',
  noPrf: 'error_noPrf',
  cancelled: 'error_cancelled',
  conflict: 'error_conflict',
  notUnlocked: 'error_notUnlocked',
  offline: 'error_offline',
  keysExist: 'error_keysExist',
  vaultExists: 'error_vaultExists',
  vaultInSetup: 'error_vaultInSetup',
  noBackupKey: 'error_noBackupKey',
  membersTimeout: 'error_membersTimeout',
  fileTooLarge: 'error_fileTooLarge',
  broken: 'error_broken',
  rotationTooLarge: 'error_rotationTooLarge',
  noFingerprint: 'error_noFingerprint',
  memberNoKeys: 'error_memberNoKeys',
  failed: 'error_failed',
} as const satisfies Record<VaultError, keyof VaultI18n>;
