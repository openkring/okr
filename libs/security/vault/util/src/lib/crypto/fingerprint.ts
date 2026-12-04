import { utf8 } from './encoding';
import { VaultCryptoError } from './errors';

const ITERATIONS = 5200;

function canon(k: JsonWebKey): string {
  if (!k?.kty || !k.crv || !k.x || !k.y) throw new VaultCryptoError('format', 'incomplete public key');
  return `${k.crv}|${k.x}|${k.y}`;
}

const sha512 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-512', b as unknown as BufferSource));

/**
 * Per-person safety number over identity then signing public key (fixed order):
 * 5200 chained SHA-512 rounds, six 5-digit groups.
 */
export async function fingerprint(personKey: string, identity: JsonWebKey, signing: JsonWebKey): Promise<string> {
  if (!personKey || personKey.includes('|')) throw new VaultCryptoError('format', 'invalid personKey');
  const input = utf8(`vault:v1:fp|${personKey}|${canon(identity)}|${canon(signing)}`);
  let h = await sha512(input);
  for (let i = 1; i < ITERATIONS; i++) {
    const buf = new Uint8Array(h.length + input.length);
    buf.set(h);
    buf.set(input, h.length);
    h = await sha512(buf);
  }
  const groups: string[] = [];
  for (let c = 0; c < 6; c++) {
    let n = 0;
    for (let i = 0; i < 5; i++) n = n * 256 + h[c * 5 + i];
    groups.push(String(n % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}
