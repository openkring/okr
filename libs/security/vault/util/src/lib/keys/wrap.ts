import type { AukWrap, SealedBox } from '@okr/shared-models';
import { importAesKey, open, seal } from '../crypto/aead';
import { utf8 } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';

const bs = (b: Uint8Array) => b as unknown as BufferSource;
const HKDF_SALT = new Uint8Array(32);

/** AAD of an AUK box: `vault:v1:auk:{method}`. */
export const aukAad = (method: AukWrap['method']): Uint8Array => utf8(`vault:v1:auk:${method}`);

/** HKDF-SHA-256 (zero salt) of high-entropy input material -> non-extractable AES-256-GCM key. */
export async function hkdfAesKey(ikm: Uint8Array, info: string): Promise<CryptoKey> {
  const hk = await crypto.subtle.importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits']);
  const raw = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bs(HKDF_SALT), info: bs(utf8(info)) }, hk, 256);
  return importAesKey(new Uint8Array(raw));
}

export async function sealAuk(key: CryptoKey, auk: Uint8Array, method: AukWrap['method']): Promise<SealedBox> {
  if (auk.length !== 32) throw new VaultCryptoError('format', 'AUK must be 32 bytes');
  return seal(key, auk, aukAad(method));
}

/** A decrypt failure is mapped to `failKind` ('password' for user-entered secrets). */
export async function openAuk(key: CryptoKey, box: SealedBox, method: AukWrap['method'], failKind: 'password' | 'decrypt'): Promise<Uint8Array> {
  try {
    return await open(key, box, aukAad(method));
  } catch (e) {
    if (failKind === 'password' && e instanceof VaultCryptoError && e.kind === 'decrypt') throw new VaultCryptoError('password');
    throw e;
  }
}
