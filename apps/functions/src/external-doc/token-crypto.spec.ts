import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openToken, sealToken } from './token-crypto';

const key = () => randomBytes(32).toString('base64');

describe('token-crypto', () => {
  it('round-trips', () => {
    const k = key();
    const sealed = sealToken('refresh-token', k, 'conn-a');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed.split('.')).toHaveLength(4);
    expect(openToken(sealed, k, 'conn-a')).toBe('refresh-token');
  });

  it('produces different output for the same input (random IV)', () => {
    const k = key();
    expect(sealToken('x', k, 'a')).not.toBe(sealToken('x', k, 'a'));
  });

  it('throws when ciphertext is tampered', () => {
    const k = key();
    const parts = sealToken('refresh-token', k, 'conn-a').split('.');
    const ct = Buffer.from(parts[3], 'base64url');
    ct[0] ^= 1;
    parts[3] = ct.toString('base64url');
    expect(() => openToken(parts.join('.'), k, 'conn-a')).toThrow();
  });

  it('throws on a different aad', () => {
    const k = key();
    const sealed = sealToken('refresh-token', k, 'conn-a');
    expect(() => openToken(sealed, k, 'conn-b')).toThrow();
  });

  it('throws on a different key', () => {
    const sealed = sealToken('refresh-token', key(), 'conn-a');
    expect(() => openToken(sealed, key(), 'conn-a')).toThrow();
  });

  it('throws when the tag is truncated to 4 bytes', () => {
    const k = key();
    const parts = sealToken('refresh-token', k, 'conn-a').split('.');
    parts[2] = Buffer.from(parts[2], 'base64url').subarray(0, 4).toString('base64url');
    expect(() => openToken(parts.join('.'), k, 'conn-a')).toThrow();
  });

  it('throws when the IV has the wrong length', () => {
    const k = key();
    const parts = sealToken('refresh-token', k, 'conn-a').split('.');
    parts[1] = randomBytes(16).toString('base64url');
    expect(() => openToken(parts.join('.'), k, 'conn-a')).toThrow();
  });

  it('throws on malformed input and unknown version', () => {
    const k = key();
    expect(() => openToken('garbage', k, 'a')).toThrow();
    expect(() => openToken(sealToken('x', k, 'a').replace('v1.', 'v2.'), k, 'a')).toThrow();
  });

  it('rejects keys that are not 32 bytes', () => {
    expect(() => sealToken('x', '', 'a')).toThrow();
    expect(() => sealToken('x', randomBytes(16).toString('base64'), 'a')).toThrow();
  });
});
