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
