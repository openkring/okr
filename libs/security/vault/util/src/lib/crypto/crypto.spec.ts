import { describe, expect, it } from 'vitest';
import { fingerprint } from './fingerprint';
import type { WrappedKey } from '@okr/shared-models';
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
  const idPub: JsonWebKey = { kty: 'EC', crv: 'P-256', x: '_SXkgNfL_5iojxJJlwbh0WZGaXMptUaNhiB-o42SSOU', y: 'WY9IoKc2V5nrw4ss-V8Dr-I-GSCcgwsXtplZlEiB37U' };
  const sgPub: JsonWebKey = { kty: 'EC', crv: 'P-256', x: 'XSyZx0-fbWjuuTueIuWbIWnvg60ANOn6bMfkBwRAoZA', y: 'SWS_fTKdoM9KfFeQ6J2b4eh5nH_K4FGF1PUdFIwHFOw' };

  it('matches the pinned vector (verified independently with node:crypto)', async () => {
    expect(await fingerprint('p1', idPub, sgPub)).toBe('48328 07956 74835 48057 64540 05545');
  });
  it('has six groups of five digits', async () => {
    expect(await fingerprint('p1', idPub, sgPub)).toMatch(/^\d{5}( \d{5}){5}$/);
  });
  it('differs by personKey and by key order', async () => {
    const f = await fingerprint('p1', idPub, sgPub);
    expect(await fingerprint('p2', idPub, sgPub)).not.toBe(f);
    expect(await fingerprint('p1', sgPub, idPub)).not.toBe(f);
  });
  it('validates input', async () => {
    await expect(fingerprint('', idPub, sgPub)).rejects.toMatchObject({ kind: 'format' });
    await expect(fingerprint('a|b', idPub, sgPub)).rejects.toMatchObject({ kind: 'format' });
    await expect(fingerprint('p1', { kty: 'EC', crv: 'P-256', x: 'a' }, sgPub)).rejects.toMatchObject({ kind: 'format' });
    await expect(fingerprint('p1', idPub, { kty: 'EC' })).rejects.toMatchObject({ kind: 'format' });
  });
});

describe('hardening', () => {
  const ID_PRIV: JsonWebKey = { kty: 'EC', crv: 'P-256', ext: true, key_ops: ['deriveBits'], x: '_SXkgNfL_5iojxJJlwbh0WZGaXMptUaNhiB-o42SSOU', y: 'WY9IoKc2V5nrw4ss-V8Dr-I-GSCcgwsXtplZlEiB37U', d: 'CXjmWC6kU5TZRx2tLYv_sTolnRhFYoAq6CFVsgPLIa8' };
  const WRAP: WrappedKey = {
    epk: { kty: 'EC', crv: 'P-256', x: 'UDMKBGeS6mhKSo8B8COXT2q0uiTpGWUAYfflXm8iidc', y: 'ECA9NK_bs3oAQc3sOWrcMvKE6TdSp-zdxhYUSdYdnf0' },
    iv: 'rhqILkveOA1zIMOa',
    ct: 'kWwh9odJNMK9ydCPtXWwlLZ426JrkBhVZHsskHL2MJQpEBICKq6pzqUs5_28p9l-',
  };
  const importPriv = () => crypto.subtle.importKey('jwk', ID_PRIV, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);

  it('pins the AAD byte string', () => {
    expect(Array.from(vaultAad({ tenantId: 't', vaultKey: 'v', slot: 's', keyEpoch: 1 }))).toEqual(Array.from(utf8('vault:v1|t|v|s|1')));
    expect(Array.from(vaultAad({ tenantId: 't', vaultKey: 'v', slot: 's', keyEpoch: 1 }).slice(0, 9))).toEqual([118, 97, 117, 108, 116, 58, 118, 49, 124]);
  });
  it('unwraps the pinned ECIES vector (salt, info and KDF parameters are frozen)', async () => {
    const out = await unwrapWith(await importPriv(), WRAP, utf8('vault:v1|t|v|s|1'));
    expect(fromUtf8(out)).toBe('0123456789abcdef0123456789abcdef');
  });
  it('rejects a substituted epk', async () => {
    const other = await generateIdentityKeyPair();
    const epk = await crypto.subtle.exportKey('jwk', other.publicKey);
    await expect(unwrapWith(await importPriv(), { ...WRAP, epk: { kty: epk.kty, crv: epk.crv, x: epk.x, y: epk.y } }, utf8('vault:v1|t|v|s|1'))).rejects.toMatchObject({ kind: 'decrypt' });
  });
  it('rejects a malformed epk as format', async () => {
    await expect(unwrapWith(await importPriv(), { ...WRAP, epk: { kty: 'EC' } }, utf8('vault:v1|t|v|s|1'))).rejects.toMatchObject({ kind: 'format' });
  });
  it('importAesKey requires 32 bytes', async () => {
    await expect(importAesKey(new Uint8Array(16))).rejects.toMatchObject({ kind: 'format' });
  });
  it('flipped iv in open is decrypt', async () => {
    const key = await importAesKey(randomKey());
    const box = await seal(key, utf8('x'), aad());
    const iv = fromB64(box.iv);
    iv[0] ^= 1;
    await expect(open(key, { iv: toB64(iv), ct: box.ct }, aad())).rejects.toMatchObject({ kind: 'decrypt' });
  });
  it('flipped signature byte fails verification', async () => {
    const kp = await generateSigningKeyPair();
    const pub = await crypto.subtle.exportKey('jwk', kp.publicKey);
    const sig = fromB64(await signBytes(kp.privateKey, utf8('m')));
    sig[10] ^= 1;
    expect(await verifyBytes(pub, utf8('m'), toB64(sig))).toBe(false);
  });
  it('non-OperationError is not mapped to decrypt', async () => {
    const wrongKind = await crypto.subtle.generateKey({ name: 'AES-CBC', length: 256 }, false, ['encrypt', 'decrypt']);
    const err = await open(wrongKind, { iv: toB64(new Uint8Array(12)), ct: toB64(new Uint8Array(32)) }, aad()).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as VaultCryptoError).kind).toBeUndefined();
  });
});
