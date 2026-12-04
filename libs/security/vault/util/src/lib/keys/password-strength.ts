export const MIN_VAULT_PASSWORD = 12;

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?/~';

/**
 * Deterministic estimate, no dictionary: bits = effectiveLength * log2(pool), where the pool is
 * the sum of the character classes used and the effective length is the number of distinct
 * characters, reduced by adjacent repeats and ascending/descending runs (abc, 321).
 * Thresholds (bits): <28 -> 0, <40 -> 1, <60 -> 2, <80 -> 3, else 4.
 */
export function passwordStrength(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (!pw) return 0;
  const chars = [...pw];
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 25;
  if (pool === 0) pool = 26;
  let seq = 0;
  for (let i = 1; i < chars.length; i++) {
    const d = chars[i].codePointAt(0)! - chars[i - 1].codePointAt(0)!;
    if (Math.abs(d) <= 1) seq++;
  }
  const eff = Math.max(0, Math.min(new Set(chars).size, chars.length - seq));
  const bits = eff * Math.log2(pool);
  return bits < 28 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
}

/** Uniform integer in [0, n) by rejection sampling (no modulo bias). */
function randomInt(n: number): number {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return buf[0] % n;
}

const pick = (s: string) => s[randomInt(s.length)];

/**
 * length 12-64 (else throws). `words: true` builds a pronounceable password from alternating
 * consonants and vowels (random case) instead of random letters; digits / symbols are mixed in at
 * random positions when requested, so at least one of each requested class is present.
 */
export function generatePassword(o: { length: number; digits: boolean; symbols: boolean; words: boolean }): string {
  if (!Number.isInteger(o.length) || o.length < MIN_VAULT_PASSWORD || o.length > 64) throw new RangeError('password length must be 12-64');
  const consonants = 'bcdfghjklmnprstvwz';
  const vowels = 'aeiou';
  const out: string[] = [];
  for (let i = 0; i < o.length; i++) {
    const ch = o.words ? pick(i % 2 === 0 ? consonants : vowels) : pick(LOWER + UPPER);
    out.push(o.words && randomInt(3) === 0 ? ch.toUpperCase() : ch);
  }
  const positions = Array.from({ length: o.length }, (_, i) => i);
  for (let i = positions.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  let next = 0;
  if (o.digits) out[positions[next++]] = pick(DIGITS);
  if (o.symbols) out[positions[next++]] = pick(SYMBOLS);
  // sprinkle: another ~quarter of the positions get a char from the enabled extra classes
  const extra = (o.digits ? DIGITS : '') + (o.symbols ? SYMBOLS : '');
  if (extra) for (let k = 0; k < Math.floor(o.length / 4); k++) out[positions[next++]] = pick(extra);
  return out.join('');
}
