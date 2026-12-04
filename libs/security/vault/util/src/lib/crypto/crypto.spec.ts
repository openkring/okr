import { describe, expect, it } from 'vitest';
import { fingerprint } from './fingerprint';
import { importAesKey, open, randomKey, seal } from './aead';
import { fromB64, fromUtf8, toB64, utf8, vaultAad } from './encoding';
import { generateIdentityKeyPair, unwrapWith, wrapTo } from './ecies';
import { VaultCryptoError } from './errors';
import { generateSigningKeyPair, signBytes, verifyBytes } from './sign';

const aad = (slot = 'a') => vaultAad({ tenantId: 't', vaultKey: 'v', slot, keyEpoch: 1 });

describe('encoding', () => {
  it('base64url round trip without padding', () => {
    const b = new Uint8Array([251, 255, 0, 1, 2]);
    const s = toB64(b);
    expect(s).not.toMatch(/[+/=]/);
    expect(Array.from(fromB64(s))).toEqual(Array.from(b));
  });
  it('fromB64 rejects malformed input as format', () => {
    expect(() => fromB64('a$b')).toThrow(VaultCryptoError);
  });
  it('utf8 round trip', () => expect(fromUtf8(utf8('Käse'))).toBe('Käse'));
  it('vaultAad layout', () => {
    expect(fromUtf8(vaultAad({ tenantId: 't', vaultKey: 'v', slot: 'share:p', keyEpoch: 3 }))).toBe('vault:v1|t|v|share:p|3');
  });
  it('vaultAad rejects pipes', () => {
    expect(() => vaultAad({ tenantId: 't|x', vaultKey: 'v', slot: 's', keyEpoch: 1 })).toThrow(VaultCryptoError);
    expect(() => vaultAad({ tenantId: 't', vaultKey: 'v|', slot: 's', keyEpoch: 1 })).toThrow(VaultCryptoError);
    expect(() => vaultAad({ tenantId: 't', vaultKey: 'v', slot: '|s', keyEpoch: 1 })).toThrow(VaultCryptoError);
  });
});

describe('seal/open', () => {
  it('seal/open round trip', async () => {
    const key = await importAesKey(randomKey());
    const box = await seal(key, utf8('Kasse'), aad());
    expect(fromUtf8(await open(key, box, aad()))).toBe('Kasse');
  });
  it('randomKey is 32 bytes', () => expect(randomKey().length).toBe(32));
  it('open fails on other AAD', async () => {
    const key = await importAesKey(randomKey());
    const box = await seal(key, utf8('x'), aad('a'));
    await expect(open(key, box, aad('b'))).rejects.toMatchObject({ kind: 'decrypt' });
  });
  it('open fails on flipped ciphertext byte', async () => {
    const key = await importAesKey(randomKey());
    const box = await seal(key, utf8('x'), aad());
    const ct = fromB64(box.ct);
    ct[0] ^= 1;
    await expect(open(key, { iv: box.iv, ct: toB64(ct) }, aad())).rejects.toMatchObject({ kind: 'decrypt' });
  });
  it('open on malformed base64 is format', async () => {
    const key = await importAesKey(randomKey());
    await expect(open(key, { iv: '!!', ct: '??' }, aad())).rejects.toMatchObject({ kind: 'format' });
  });
  it('seal uses a fresh IV', async () => {
    const key = await importAesKey(randomKey());
    const a = await seal(key, utf8('x'), aad());
    const b = await seal(key, utf8('x'), aad());
    expect(a.iv).not.toBe(b.iv);
    expect(fromB64(a.iv).length).toBe(12);
  });
});

describe('ecies', () => {
  it('wrapTo/unwrapWith round trip and public-only epk', async () => {
    const kp = await generateIdentityKeyPair();
    const pub = await crypto.subtle.exportKey('jwk', kp.publicKey);
    const secret = randomKey();
    const w = await wrapTo(pub, secret, aad());
    expect(Object.keys(w.epk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(Array.from(await unwrapWith(kp.privateKey, w, aad()))).toEqual(Array.from(secret));
  });
  it('unwrapWith another private key rejects', async () => {
    const a = await generateIdentityKeyPair();
    const b = await generateIdentityKeyPair();
    const w = await wrapTo(await crypto.subtle.exportKey('jwk', a.publicKey), randomKey(), aad());
    await expect(unwrapWith(b.privateKey, w, aad())).rejects.toMatchObject({ kind: 'decrypt' });
  });
  it('unwrapWith other AAD rejects', async () => {
    const a = await generateIdentityKeyPair();
    const w = await wrapTo(await crypto.subtle.exportKey('jwk', a.publicKey), randomKey(), aad('a'));
    await expect(unwrapWith(a.privateKey, w, aad('b'))).rejects.toMatchObject({ kind: 'decrypt' });
  });
});

describe('sign', () => {
  it('verifies, and fails after one byte changes', async () => {
    const kp = await generateSigningKeyPair();
    const pub = await crypto.subtle.exportKey('jwk', kp.publicKey);
    const data = utf8('hello');
    const sig = await signBytes(kp.privateKey, data);
    expect(await verifyBytes(pub, data, sig)).toBe(true);
    const bad = data.slice();
    bad[0] ^= 1;
    expect(await verifyBytes(pub, bad, sig)).toBe(false);
  });
  it('verifyBytes is false on malformed input', async () => {
    const kp = await generateSigningKeyPair();
    const pub = await crypto.subtle.exportKey('jwk', kp.publicKey);
    expect(await verifyBytes(pub, utf8('x'), '!!!')).toBe(false);
    expect(await verifyBytes({ kty: 'EC' }, utf8('x'), 'AAAA')).toBe(false);
  });
});

describe('fingerprint', () => {
  it('is order independent and well formed', async () => {
    const a = await crypto.subtle.exportKey('jwk', (await generateIdentityKeyPair()).publicKey);
    const b = await crypto.subtle.exportKey('jwk', (await generateIdentityKeyPair()).publicKey);
    const f = await fingerprint(a, b);
    expect(f).toBe(await fingerprint(b, a));
    expect(f).toMatch(/^\d{4} \d{4} \d{4}$/);
  });
});
