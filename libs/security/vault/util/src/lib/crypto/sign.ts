import { fromB64, toB64 } from './encoding';
import { VaultCryptoError } from './errors';

const bs = (b: Uint8Array) => b as unknown as BufferSource;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;

export function generateSigningKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']);
}

/** ECDSA P-256 / SHA-256, raw (P1363) signature, base64url. */
export async function signBytes(priv: CryptoKey, data: Uint8Array): Promise<string> {
  try {
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, bs(data));
    return toB64(new Uint8Array(sig));
  } catch {
    throw new VaultCryptoError('format', 'cannot sign');
  }
}

/** Never throws: a bad signature or malformed input is `false`. */
export async function verifyBytes(pub: JsonWebKey, data: Uint8Array, sig: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, ECDSA, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, bs(fromB64(sig)), bs(data));
  } catch {
    return false;
  }
}
