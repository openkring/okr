import type { AukWrap } from '@okr/shared-models';
import { utf8 } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { hkdfAesKey, openAuk, sealAuk } from './wrap';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const LENGTH = 26;
const INFO = 'vault:v1:recovery';

/** 130 random bits as 26 RFC 4648 base32 characters, grouped `XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-X`. */
export function generateRecoveryCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(17)); // 136 bits, the first 130 are used
  let out = '';
  for (let i = 0; i < LENGTH; i++) {
    let v = 0;
    for (let b = 0; b < 5; b++) {
      const bit = i * 5 + b;
      v = (v << 1) | ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
    }
    out += ALPHABET[v];
  }
  return out.match(/.{1,5}/g)!.join('-');
}

/** Strips spaces and dashes, upper-cases; `undefined` unless exactly 26 characters of A-Z2-7. */
export function normalizeRecoveryCode(input: string): string | undefined {
  const c = input.replace(/[\s-]+/g, '').toUpperCase();
  return c.length === LENGTH && [...c].every((ch) => ALPHABET.includes(ch)) ? c : undefined;
}

/** No Argon2: the code carries 130 bits of entropy, HKDF is enough. */
async function key(code: string): Promise<CryptoKey> {
  const n = normalizeRecoveryCode(code);
  if (!n) throw new VaultCryptoError('password', 'malformed recovery code');
  return hkdfAesKey(utf8(n), INFO);
}

export async function wrapAukWithRecovery(auk: Uint8Array, code: string): Promise<AukWrap> {
  return { method: 'recovery', box: await sealAuk(await key(code), auk, 'recovery') };
}

/** Wrong or malformed code -> `VaultCryptoError('password')` (same kind as a wrong password). */
export async function unwrapAukWithRecovery(w: AukWrap, code: string): Promise<Uint8Array> {
  return openAuk(await key(code), w.box, 'recovery', 'password');
}
