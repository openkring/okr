import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** Personal link tokens and the transfer password (spec 1.115 §4.2). */

const SALT_BYTES = 16;
const KEY_BYTES = 32;

/**
 * The alias service's 'base32-safe' alphabet (libs/system/alias/util alias-key.util.ts): lower case,
 * no 0/o/1/l — a code survives being read aloud or retyped from paper. Exactly 32 symbols.
 */
const SHORT_CODE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
/** 16 symbols × 5 bits = 80 bits: unguessable at the public API's per-IP lookup budget. */
const SHORT_CODE_LENGTH = 16;

/**
 * The secret part of a personal link, short enough to dictate or print (spec 1.115 §4.2: the short
 * personal link is `<appBaseUrl>/t/<token>`). Only its hash is stored. `byte & 31` is unbiased:
 * 256 is a multiple of the 32-symbol alphabet. Tokens of older transfers (43-char base64url) stay
 * valid — the lookup only hashes what it is given.
 */
export function newToken(): string {
  return [...randomBytes(SHORT_CODE_LENGTH)].map(b => SHORT_CODE_ALPHABET[b & 31]).join('');
}

/** sha256 hex of a token: what `file-transfers.tokenHashes` holds and the public lookup compares. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function scryptAsync(pw: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pw, salt, KEY_BYTES, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** scrypt with a random salt, stored as 'salt:hash' (both hex). */
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scryptAsync(pw, salt);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

/** Timing-safe check against a 'salt:hash' value; a malformed stored value never matches. */
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [saltHex, keyHex] = (stored ?? '').split(':');
  if (!saltHex || !keyHex || !/^[0-9a-f]+$/.test(saltHex) || !/^[0-9a-f]+$/.test(keyHex)) return false;
  const expected = Buffer.from(keyHex, 'hex');
  if (expected.length !== KEY_BYTES) return false;
  const actual = await scryptAsync(pw, Buffer.from(saltHex, 'hex'));
  return timingSafeEqual(actual, expected);
}
