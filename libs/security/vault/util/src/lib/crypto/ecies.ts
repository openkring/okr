import type { WrappedKey } from '@okr/shared-models';
import { fromB64, utf8 } from './encoding';
import { VaultCryptoError } from './errors';
import { importAesKey, open, seal } from './aead';

const bs = (b: Uint8Array) => b as unknown as BufferSource;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const HKDF_SALT = new Uint8Array(32);
const HKDF_INFO = utf8('vault:v1:ecies');

/** ECDH P-256 identity key pair; private key is extractable so the keyset can be sealed. */
export function generateIdentityKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
}

async function deriveKey(priv: CryptoKey, pub: CryptoKey): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveBits']);
  const raw = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bs(HKDF_SALT), info: bs(HKDF_INFO) }, hk, 256);
  return importAesKey(new Uint8Array(raw));
}

async function importPublic(jwk: JsonWebKey): Promise<CryptoKey> {
  try {
    return await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, ECDH, true, []);
  } catch {
    throw new VaultCryptoError('format', 'invalid public key');
  }
}

export async function wrapTo(recipient: JsonWebKey, secret: Uint8Array, aad: Uint8Array): Promise<WrappedKey> {
  const pub = await importPublic(recipient);
  const eph = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const key = await deriveKey(eph.privateKey, pub);
  const box = await seal(key, secret, aad);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', eph.publicKey);
  return { epk: { kty, crv, x, y }, iv: box.iv, ct: box.ct };
}

export async function unwrapWith(priv: CryptoKey, w: WrappedKey, aad: Uint8Array): Promise<Uint8Array> {
  const epk = await importPublic(w.epk);
  fromB64(w.iv);
  fromB64(w.ct);
  let key: CryptoKey;
  try {
    key = await deriveKey(priv, epk);
  } catch {
    throw new VaultCryptoError('decrypt');
  }
  return open(key, { iv: w.iv, ct: w.ct }, aad);
}

