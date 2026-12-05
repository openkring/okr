export type VaultCryptoErrorKind = 'decrypt' | 'verify' | 'password' | 'format';

/** Every failure of the vault crypto layer; `kind` tells the UI which message to show. */
export class VaultCryptoError extends Error {
  public readonly kind: VaultCryptoErrorKind;

  constructor(kind: VaultCryptoErrorKind, message?: string) {
    super(message ?? `vault crypto error: ${kind}`);
    this.name = 'VaultCryptoError';
    this.kind = kind;
  }
}

/**
 * One vault's `_recovery` share blocks a backup-key renewal: not of the old key or epoch, not signed by its granter,
 * or it does not open. `vaultDocKey` names the vault so the caller can say which one (§15.3).
 */
export class VaultRecoveryShareError extends VaultCryptoError {
  constructor(public readonly vaultDocKey: string, message: string) {
    super('verify', message);
    this.name = 'VaultRecoveryShareError';
  }
}
