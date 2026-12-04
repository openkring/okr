import type { WrappedKey } from '@okr/shared-models';
import { fromB64, utf8 } from './encoding';
import { VaultCryptoError } from './errors';
import { importAesKey, open, seal, toDecryptError } from './aead';

const bs = (b: Uint8Array) => b as unknown as BufferSource;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const HKDF_SALT = new Uint8Array(32);
const INFO_PREFIX = 'vault:v1:ecies|';

const canon = (k: JsonWebKey) => `${k.crv}|${k.x}|${k.y}`;

/** ECDH P-256 identity key pair; private key is extractable so the keyset can be sealed. */
export function generateIdentityKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
}

/** HKDF info binds both public keys: `vault:v1:ecies|{epk}|{recipient}`. */
async function deriveKey(priv: CryptoKey, pub: CryptoKey, epk: JsonWebKey, recipient: JsonWebKey): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveBits']);
  const info = utf8(`${INFO_PREFIX}${canon(epk)}|${canon(recipient)}`);
  const raw = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bs(HKDF_SALT), info: bs(info) }, hk, 256);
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
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', eph.publicKey);
  const epk: JsonWebKey = { kty, crv, x, y };
  const key = await deriveKey(eph.privateKey, pub, epk, recipient);
  const box = await seal(key, secret, aad);
  return { epk, iv: box.iv, ct: box.ct };
}

/**
 * The recipient public key (bound into HKDF info) is derived from the private key by exporting its
 * JWK; identity private keys are extractable by design, so no extra argument is needed.
 */
export async function unwrapWith(priv: CryptoKey, w: WrappedKey, aad: Uint8Array): Promise<Uint8Array> {
  const epk = await importPublic(w.epk);
  fromB64(w.iv);
  fromB64(w.ct);
  let key: CryptoKey;
  try {
    const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', priv);
    key = await deriveKey(priv, epk, w.epk, { kty, crv, x, y });
  } catch (e) {
    throw toDecryptError(e);
  }
  return open(key, { iv: w.iv, ct: w.ct }, aad);
}
