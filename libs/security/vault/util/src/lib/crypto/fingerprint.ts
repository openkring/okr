import { utf8 } from './encoding';

const canon = (k: JsonWebKey) => `${k.crv}|${k.x}|${k.y}`;

/** Order-independent safety number of two public keys: `dddd dddd dddd`. */
export async function fingerprint(a: JsonWebKey, b: JsonWebKey): Promise<string> {
  const [first, second] = [canon(a), canon(b)].sort();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(`${first}\n${second}`) as unknown as BufferSource));
  let n = 0;
  for (let i = 0; i < 5; i++) n = n * 256 + digest[i];
  const s = String(n % 1_000_000_000_000).padStart(12, '0');
  return `${s.slice(0, 4)} ${s.slice(4, 8)} ${s.slice(8, 12)}`;
}
