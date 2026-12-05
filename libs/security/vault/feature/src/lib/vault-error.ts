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
  unavailable: 'unavailable',
  keysExist: 'error_keysExist',
  vaultExists: 'error_vaultExists',
  officeVaultExists: 'error_officeVaultExists',
  vaultInSetup: 'error_vaultInSetup',
  noBackupKey: 'error_noBackupKey',
  membersTimeout: 'error_membersTimeout',
  fileTooLarge: 'error_fileTooLarge',
  broken: 'error_broken',
  noFingerprint: 'error_noFingerprint',
  memberNoKeys: 'error_memberNoKeys',
  trustees: 'error_trustees',
  backupExists: 'error_backupExists',
  trusteeNoKeys: 'error_trusteeNoKeys',
  notTrustee: 'error_notTrustee',
  recoveryTarget: 'error_recoveryTarget',
  noRecoveryShare: 'error_noRecoveryShare',
  ownRequest: 'error_ownRequest',
  alreadyApproved: 'error_alreadyApproved',
  recoveryClosed: 'error_recoveryClosed',
  spokeInPerson: 'error_spokeInPerson',
  notEnoughApprovals: 'error_notEnoughApprovals',
  notDealer: 'error_notDealer',
  backupInvalid: 'backup_invalid',
  notAdmin: 'error_notAdmin',
  unchanged: 'error_unchanged',
  changeOpen: 'error_changeOpen',
  backupRenewed: 'error_backupRenewed',
  blockedVault: 'error_blockedVault',
  blockedTrustee: 'error_blockedTrustee',
  backupUnverified: 'recovery_backupUnverified',
  chainIncomplete: 'error_chainIncomplete',
  failed: 'error_failed',
} as const satisfies Record<VaultError, keyof VaultI18n>;

/**
 * A refusal of a vault flow that is not a crypto error; the store shows its kind as lastError. `subject` fills
 * `{name}` in the text: a vault's name ('blockedVault') or a personKey the store resolves to a name ('blockedTrustee').
 */
export class VaultRefusal extends Error {
  constructor(public readonly kind: VaultError, public readonly subject?: string) {
    super(kind);
  }
}

/** A Firestore / callable permission denial (e.g. a `userKeys` doc detached from my tenant on its person's exit). */
export function isDenied(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === 'permission-denied' || code === 'firestore/permission-denied';
}

/** Maps a refusal message of the `vault` callable to its error kind; anything else is rethrown as it is. */
export function mapOpRefusal(e: unknown, map: Record<string, VaultError>): never {
  const message = (e as { message?: unknown } | null)?.message;
  const kind = typeof message === 'string' ? map[message] : undefined;
  if (kind) throw new VaultRefusal(kind);
  throw e;
}

/** A lock (or another person's sign-in) overtook a running flow: its result is thrown away, no error shown. */
export class VaultSuperseded extends Error {}
