import { VaultCryptoError } from './errors';

const B64URL = /^[A-Za-z0-9_-]*$/;

/** base64url, no padding. */
export function toB64(b: Uint8Array): string {
  let s = '';
  for (const byte of b) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Inverse of {@link toB64}; malformed input throws `VaultCryptoError('format')`. */
export function fromB64(s: string): Uint8Array {
  if (typeof s !== 'string' || !B64URL.test(s) || s.length % 4 === 1) throw new VaultCryptoError('format', 'malformed base64url');
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    throw new VaultCryptoError('format', 'malformed base64url');
  }
}

export function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

export function fromUtf8(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}

/** AAD `vault:v1|{tenantId}|{vaultKey}|{slot}|{keyEpoch}`; slot is the itemKey or `share:{personKey}`. */
export function vaultAad(p: { tenantId: string; vaultKey: string; slot: string; keyEpoch: number }): Uint8Array {
  for (const part of [p.tenantId, p.vaultKey, p.slot]) {
    if (part.includes('|')) throw new VaultCryptoError('format', 'AAD part must not contain |');
  }
  return utf8(`vault:v1|${p.tenantId}|${p.vaultKey}|${p.slot}|${p.keyEpoch}`);
}
