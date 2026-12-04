import type { SealedBox } from '@okr/shared-models';
import { fromB64, toB64 } from './encoding';
import { VaultCryptoError } from './errors';

// Typed-array generics differ between DOM lib versions; WebCrypto accepts any BufferSource.
const bs = (b: Uint8Array) => b as unknown as BufferSource;

/** Only WebCrypto's OperationError is a decrypt failure; anything else is rethrown unchanged. */
export function toDecryptError(e: unknown): unknown {
  return (e as { name?: string } | null)?.name === 'OperationError' ? new VaultCryptoError('decrypt') : e;
}

export function randomKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

export async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new VaultCryptoError('format', 'AES key must be 32 bytes');
  return crypto.subtle.importKey('raw', bs(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(key: CryptoKey, plain: Uint8Array, aad: Uint8Array): Promise<SealedBox> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad) }, key, bs(plain));
  return { iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}

export async function open(key: CryptoKey, box: SealedBox, aad: Uint8Array): Promise<Uint8Array> {
  const iv = fromB64(box.iv);
  const ct = fromB64(box.ct);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad) }, key, bs(ct));
    return new Uint8Array(plain);
  } catch (e) {
    throw toDecryptError(e);
  }
}
