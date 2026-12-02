import { describe, expect, it } from 'vitest';

import {
  CODE_ALPHABET, CODE_LENGTH, CODE_LIMIT_PER_HOUR, codeId, decideCreate, decideRedeem, formatCode, generateCode, isRedeemBurst, keepsRedeemReservation,
  normalizeCode, REDEEM_LIMIT_PER_IP, REDEEM_LIMIT_PER_TENANT, redeemIpKey, REDEEM_WINDOW_MILLIS, type LoginCodeDoc,
} from './login-code.logic';

const NOW = 1_800_000_000_000;
const stored = (over: Partial<LoginCodeDoc> = {}): LoginCodeDoc => ({ uid: 'u1', tenantId: 'scs', createdAt: NOW - 60_000, expiresAt: NOW + 60_000, ...over });

describe('generateCode / normalizeCode / codeId', () => {
  it('builds XXXX-XXXX-XXXX from the unambiguous alphabet', () => {
    const code = generateCode();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (const c of code.replace(/-/g, '')) expect(CODE_ALPHABET).toContain(c);
    expect(CODE_ALPHABET).not.toMatch(/[01OIL]/);
    expect(CODE_ALPHABET).toHaveLength(31);
  });

  it('uses the random source for every character', () => {
    let i = 0;
    expect(generateCode(() => i++)).toBe('ABCD-EFGH-JKMN');
  });

  it('has at least 59 bits of entropy', () => {
    expect(CODE_LENGTH).toBe(12);
    expect(CODE_LENGTH * Math.log2(CODE_ALPHABET.length)).toBeGreaterThan(59);
  });

  it('formats a normalized code in groups of four', () => {
    expect(formatCode('K7QM3XRTP9WA')).toBe('K7QM-3XRT-P9WA');
  });

  it('accepts the code typed with any case, dashes or blanks', () => {
    expect(normalizeCode(' k7qm-3xrt-p9wa ')).toBe('K7QM3XRTP9WA');
    expect(normalizeCode('K7QM 3XRT P9WA')).toBe('K7QM3XRTP9WA');
    expect(normalizeCode('K7QM3XRTP9WA')).toBe('K7QM3XRTP9WA');
  });

  it('rejects what cannot be a code', () => {
    // the old 8-character codes no longer pass, and neither does one character too few or too many
    for (const bad of [undefined, 42, '', 'K7QM-3XRT', 'K7QM-3XRT-P9W', 'K7QM-3XRT-P9WAA', 'K7QM-3XRT-P9W0', 'K7QM-3XRT-P9WI']) expect(normalizeCode(bad)).toBeUndefined();
  });

  it('stores only a hash, the same for every spelling of the code', () => {
    const id = codeId('K7QM3XRTP9WA');
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).not.toContain('K7QM');
    expect(codeId(normalizeCode('k7qm-3xrt-p9wa') as string)).toBe(id);
  });
});

describe('decideCreate', () => {
  const user = { tenants: ['scs'], roles: { admin: true } };
  it('allows a signed-in admin of the tenant', () => {
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', userDoc: user, codesLastHour: 0 })).toEqual({ ok: true, tenantId: 'scs' });
  });
  it('refuses without sign-in, tenant, user doc, membership, or over the limit', () => {
    expect(decideCreate({ tenantId: 'scs', userDoc: user, codesLastHour: 0 })).toEqual({ ok: false, code: 'unauthenticated' });
    expect(decideCreate({ uid: 'u1', tenantId: '', userDoc: user, codesLastHour: 0 })).toEqual({ ok: false, code: 'invalid-argument' });
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', codesLastHour: 0 })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', userDoc: { tenants: ['scs'], disabled: true }, codesLastHour: 0 })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideCreate({ uid: 'u1', tenantId: 'bka', userDoc: user, codesLastHour: 0 })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', userDoc: user, codesLastHour: CODE_LIMIT_PER_HOUR })).toEqual({ ok: false, code: 'resource-exhausted' });
  });
  it('refuses a member who is not admin', () => {
    for (const userDoc of [{ tenants: ['scs'] }, { tenants: ['scs'], roles: {} }, { tenants: ['scs'], roles: { registered: true, privileged: true } }, { tenants: ['scs'], roles: { admin: false } }]) {
      expect(decideCreate({ uid: 'u1', tenantId: 'scs', userDoc, codesLastHour: 0 })).toEqual({ ok: false, code: 'permission-denied' });
    }
  });
});

describe('decideRedeem', () => {
  const user = { tenants: ['scs'], roles: { admin: true } };
  it('refuses a code whose owner is not (or no longer) admin', () => {
    for (const userDoc of [{ tenants: ['scs'] }, { tenants: ['scs'], roles: { admin: false } }]) {
      expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc })).toEqual({ ok: false, code: 'permission-denied' });
    }
  });
  it('hands out the uid of a fresh code for its tenant', () => {
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: user })).toEqual({ ok: true, uid: 'u1' });
  });
  it('an unknown code and a code of another tenant look the same', () => {
    expect(decideRedeem({ tenantId: 'scs', now: NOW, userDoc: user })).toEqual({ ok: false, code: 'not-found' });
    expect(decideRedeem({ stored: stored(), tenantId: 'bka', now: NOW, userDoc: user })).toEqual({ ok: false, code: 'not-found' });
  });
  it('refuses an expired code, at the expiry instant too', () => {
    expect(decideRedeem({ stored: stored({ expiresAt: NOW }), tenantId: 'scs', now: NOW, userDoc: user })).toEqual({ ok: false, code: 'deadline-exceeded' });
  });
  it('refuses a user that is gone, disabled, or no longer in the tenant', () => {
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: { tenants: ['scs'], disabled: true } })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: user, authDisabled: true })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: { tenants: ['bka'] } })).toEqual({ ok: false, code: 'permission-denied' });
  });
  it('refuses a missing tenant id', () => {
    expect(decideRedeem({ stored: stored(), tenantId: undefined, now: NOW, userDoc: user })).toEqual({ ok: false, code: 'invalid-argument' });
  });
});

describe('redeem throttle', () => {
  it('keeps the reserved slots only for an unknown code, the outcome of a guess', () => {
    expect(keepsRedeemReservation('not-found')).toBe(true);
    for (const o of ['ok', 'invalid-argument', 'deadline-exceeded', 'permission-denied', 'failed-precondition', 'unavailable'] as const) {
      expect(keepsRedeemReservation(o)).toBe(false);
    }
  });

  it('reports a burst exactly on the reservation that takes the last slot of a tenant', () => {
    expect(isRedeemBurst({ allowed: true, remaining: 1 })).toBe(false);
    expect(isRedeemBurst({ allowed: true, remaining: 0 })).toBe(true);
    expect(isRedeemBurst({ allowed: false, remaining: 0 })).toBe(false);
  });

  it('fails closed, and the tenant backstop sits well above the per-IP limit', () => {
    expect(REDEEM_LIMIT_PER_IP.failClosed).toBe(true);
    expect(REDEEM_LIMIT_PER_TENANT.failClosed).toBe(true);
    expect(REDEEM_LIMIT_PER_IP.windowMs).toBe(REDEEM_WINDOW_MILLIS);
    expect(REDEEM_LIMIT_PER_TENANT.windowMs).toBe(REDEEM_WINDOW_MILLIS);
    expect(REDEEM_LIMIT_PER_TENANT.limit).toBeGreaterThanOrEqual(10 * REDEEM_LIMIT_PER_IP.limit);
  });

  it('keeps a valid code safe: a day at the tenant limit is far below what guessing a 12-character code needs', () => {
    const guessesPerDay = REDEEM_LIMIT_PER_TENANT.limit * (24 * 60 * 60 * 1000 / REDEEM_WINDOW_MILLIS);
    expect(guessesPerDay / CODE_ALPHABET.length ** CODE_LENGTH).toBeLessThan(1e-13);
  });

  it('keys an IPv6 caller by its /64, so one customer block cannot rotate addresses', () => {
    expect(redeemIpKey('2001:db8:aa:bb:1:2:3:4')).toBe('2001:db8:aa:bb::/64');
    expect(redeemIpKey('2001:0db8:00aa:00bb:ffff:0:0:1')).toBe('2001:db8:aa:bb::/64');
    expect(redeemIpKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(redeemIpKey('2001:DB8:AA:BB::9')).toBe('2001:db8:aa:bb::/64');
    expect(redeemIpKey('2001:db8:aa:bb::1')).toBe(redeemIpKey('2001:db8:aa:bb:dead:beef:1:2'));
  });

  it('keeps IPv4, IPv4-mapped IPv6 and unparsable keys as the address', () => {
    expect(redeemIpKey('203.0.113.7')).toBe('203.0.113.7');
    expect(redeemIpKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(redeemIpKey('unknown')).toBe('unknown');
    expect(redeemIpKey('1:2:3')).toBe('1:2:3');
  });
});
