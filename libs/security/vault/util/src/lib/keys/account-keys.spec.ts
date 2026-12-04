import { describe, expect, it } from 'vitest';
import { VaultCryptoError } from '../crypto/errors';
import { createAccountKeys, openKeyset, sealKeyset } from './account-keys';
import { wrapAukWithPassword, unwrapAukWithPassword } from './argon2';
import { generateRecoveryCode, normalizeRecoveryCode, unwrapAukWithRecovery, wrapAukWithRecovery } from './recovery-code';
import { unwrapAukWithPrf, VAULT_PRF_SALT, wrapAukWithPrf } from './prf';
import { generatePassword, MIN_VAULT_PASSWORD, passwordStrength } from './password-strength';
import { wrapTo, unwrapWith } from '../crypto/ecies';
import { signBytes, verifyBytes } from '../crypto/sign';
import { randomKey } from '../crypto/aead';
import { toB64, utf8 } from '../crypto/encoding';

const FAST = { m: 1024, t: 1, p: 1 };
const kindOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as VaultCryptoError).kind;
  }
  return 'resolved';
};

describe('keyset', () => {
  it('seal/open round trip keeps working keys', async () => {
    const { keyset, auk } = await createAccountKeys();
    const box = await sealKeyset(keyset, auk);
    const opened = await openKeyset(box, auk, keyset.publicKeys);
    const w = await wrapTo(opened.publicKeys.identity, utf8('s'), utf8('a'));
    expect(Array.from(await unwrapWith(opened.identity.privateKey, w, utf8('a')))).toEqual(Array.from(utf8('s')));
    const sig = await signBytes(opened.signing.privateKey, utf8('d'));
    expect(await verifyBytes(opened.publicKeys.signing, utf8('d'), sig)).toBe(true);
  });
  it('other AUK -> decrypt', async () => {
    const { keyset, auk } = await createAccountKeys();
    const box = await sealKeyset(keyset, auk);
    expect(await kindOf(openKeyset(box, randomKey(), keyset.publicKeys))).toBe('decrypt');
  });
  it('mismatching public keys -> verify', async () => {
    const a = await createAccountKeys();
    const b = await createAccountKeys();
    const box = await sealKeyset(a.keyset, a.auk);
    expect(await kindOf(openKeyset(box, a.auk, b.keyset.publicKeys))).toBe('verify');
  });
});

describe('password wrap', () => {
  it('round trip, stores kdf, wrong password -> password', async () => {
    const auk = randomKey();
    const w = await wrapAukWithPassword(auk, 'correct horse battery', FAST);
    expect(w.method).toBe('password');
    expect(w.kdf).toEqual(FAST);
    expect(Array.from(await unwrapAukWithPassword(w, 'correct horse battery'))).toEqual(Array.from(auk));
    expect(await kindOf(unwrapAukWithPassword(w, 'wrong'))).toBe('password');
  });
});

describe('hardening', () => {
  it('rejects out-of-range kdf without running argon2', async () => {
    const w = await wrapAukWithPassword(randomKey(), 'pw-pw-pw-pw', FAST);
    expect(await kindOf(unwrapAukWithPassword({ ...w, kdf: { m: 4194304, t: 1, p: 1 } }, 'x'))).toBe('format');
    expect(await kindOf(unwrapAukWithPassword({ ...w, kdf: { m: 1024, t: 11, p: 1 } }, 'x'))).toBe('format');
    expect(await kindOf(wrapAukWithPassword(randomKey(), 'x', { m: 1024, t: 1, p: 5 }))).toBe('format');
  });
  it('tampered salt -> password', async () => {
    const w = await wrapAukWithPassword(randomKey(), 'pw-pw-pw-pw', FAST);
    expect(await kindOf(unwrapAukWithPassword({ ...w, salt: toB64(new Uint8Array(16)) }, 'pw-pw-pw-pw'))).toBe('password');
  });
  it('wraps of another method do not open', async () => {
    const auk = randomKey();
    const code = generateRecoveryCode();
    const pw = await wrapAukWithPassword(auk, 'pw-pw-pw-pw', FAST);
    const rec = await wrapAukWithRecovery(auk, code);
    expect(await kindOf(unwrapAukWithRecovery(pw, code))).toBe('password');
    expect(await kindOf(unwrapAukWithPassword({ ...rec, salt: pw.salt, kdf: pw.kdf }, 'pw-pw-pw-pw'))).toBe('password');
  });
  it('prf output must be 32 bytes', async () => {
    expect(await kindOf(wrapAukWithPrf(randomKey(), new ArrayBuffer(0), 'c'))).toBe('format');
    const w = await wrapAukWithPrf(randomKey(), new Uint8Array(32).buffer, 'c');
    expect(await kindOf(unwrapAukWithPrf(w, new ArrayBuffer(0)))).toBe('format');
  });
  it('sealAuk rejects (not throws) on bad length', async () => {
    expect(await kindOf(wrapAukWithRecovery(new Uint8Array(5), generateRecoveryCode()))).toBe('format');
  });
});

describe('recovery code', () => {
  it('format and normalization', () => {
    const c = generateRecoveryCode();
    expect(c).toMatch(/^[A-Z2-7]{5}(-[A-Z2-7]{5}){4}-[A-Z2-7]$/);
    expect(normalizeRecoveryCode(c.toLowerCase().replace(/-/g, ' '))).toBe(c.replace(/-/g, ''));
    expect(normalizeRecoveryCode('ABCDE-FGHIJ-KLMNO-PQRST-UVWX1-2')).toBeUndefined();
    expect(normalizeRecoveryCode('ABCDE-FGHIJ-KLMNO-PQRST-UVWX8-2')).toBeUndefined();
    expect(normalizeRecoveryCode('ABCDE')).toBeUndefined();
  });
  it('wrap round trip; wrong code rejects', async () => {
    const auk = randomKey();
    const code = generateRecoveryCode();
    const w = await wrapAukWithRecovery(auk, code);
    expect(w.method).toBe('recovery');
    expect(Array.from(await unwrapAukWithRecovery(w, code.toLowerCase()))).toEqual(Array.from(auk));
    expect(await kindOf(unwrapAukWithRecovery(w, generateRecoveryCode()))).toBe('password');
    expect(await kindOf(unwrapAukWithRecovery(w, 'nonsense'))).toBe('password');
  });
});

describe('prf wrap', () => {
  it('round trip; other output rejects', async () => {
    const auk = randomKey();
    const prf = new Uint8Array(32).fill(7).buffer;
    const w = await wrapAukWithPrf(auk, prf, 'cred1');
    expect(w.method).toBe('passkey');
    expect(w.credentialId).toBe('cred1');
    expect(Array.from(await unwrapAukWithPrf(w, prf))).toEqual(Array.from(auk));
    expect(await kindOf(unwrapAukWithPrf(w, new Uint8Array(32).fill(8).buffer))).toBe('decrypt');
  });
  it('PRF salt is 32 bytes and tenant specific', async () => {
    const a = await VAULT_PRF_SALT('scs');
    expect(a.length).toBe(32);
    expect(Array.from(a)).not.toEqual(Array.from(await VAULT_PRF_SALT('kring')));
  });
});

describe('password strength / generator', () => {
  it('rates', () => {
    expect(passwordStrength('aaaaaaaaaaaa')).toBeLessThanOrEqual(1);
    expect(passwordStrength('')).toBe(0);
    expect(passwordStrength('Tr0ub4dor&3xK!9qLm#Zv')).toBe(4);
    expect(passwordStrength(generatePassword({ length: 24, digits: true, symbols: true, words: false }))).toBeGreaterThanOrEqual(3);
  });
  it('generator lengths and classes', () => {
    expect(MIN_VAULT_PASSWORD).toBe(12);
    expect(generatePassword({ length: 64, digits: true, symbols: true, words: false }).length).toBe(64);
    expect(generatePassword({ length: 12, digits: false, symbols: false, words: false })).toMatch(/^[A-Za-z]{12}$/);
    expect(generatePassword({ length: 24, digits: true, symbols: false, words: true }).length).toBe(24);
    const g = generatePassword({ length: 16, digits: true, symbols: true, words: false });
    expect(g).toMatch(/[0-9]/);
    expect(g).toMatch(/[^A-Za-z0-9]/);
    expect(generatePassword({ length: 30, digits: false, symbols: false, words: true })).toMatch(/^[A-Za-z]{30}$/);
    const w = generatePassword({ length: 20, digits: false, symbols: false, words: true });
    expect([...w].every((ch, i) => (i % 2 === 0 ? /[bcdfghjklmnprstvwzBCDFGHJKLMNPRSTVWZ]/ : /[aeiouAEIOU]/).test(ch))).toBe(true);
    expect(() => generatePassword({ length: 8, digits: true, symbols: true, words: false })).toThrow();
    expect(() => generatePassword({ length: 65, digits: true, symbols: true, words: false })).toThrow();
  });
});
