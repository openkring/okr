import { describe, expect, it } from 'vitest';

import {
  CODE_ALPHABET, CODE_LENGTH, CODE_LIMIT_PER_HOUR, codeId, decideCreate, decideRedeem, formatCode, generateCode, isRedeemThrottled, normalizeCode,
  recordRedeemFailure, REDEEM_FAIL_LIMIT, REDEEM_FAIL_WINDOW_MILLIS, type LoginCodeDoc, type RedeemThrottleState,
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
  const user = { tenants: ['scs'] };
  it('allows a signed-in member of the tenant', () => {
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
});

describe('decideRedeem', () => {
  const user = { tenants: ['scs'] };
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
  const W = REDEEM_FAIL_WINDOW_MILLIS;
  const at = (count: number, windowStart = NOW): RedeemThrottleState => ({ windowStart, count });

  it('is open without a state and below the limit', () => {
    expect(isRedeemThrottled(undefined, NOW)).toBe(false);
    expect(isRedeemThrottled(at(REDEEM_FAIL_LIMIT - 1), NOW + 1)).toBe(false);
  });

  it('pauses every redeem once the limit is reached within the window', () => {
    expect(isRedeemThrottled(at(REDEEM_FAIL_LIMIT), NOW + 1)).toBe(true);
    expect(isRedeemThrottled(at(REDEEM_FAIL_LIMIT + 5), NOW + W - 1)).toBe(true);
  });

  it('opens again when the window has ended', () => {
    expect(isRedeemThrottled(at(REDEEM_FAIL_LIMIT + 5), NOW + W)).toBe(false);
  });

  it('starts a fresh window on the first failure and after an ended one', () => {
    expect(recordRedeemFailure(undefined, NOW)).toEqual({ next: at(1), tripped: false });
    expect(recordRedeemFailure(at(REDEEM_FAIL_LIMIT + 3, NOW - W), NOW)).toEqual({ next: at(1), tripped: false });
  });

  it('counts within the window and trips exactly once, on the failure that reaches the limit', () => {
    let state: RedeemThrottleState | undefined;
    const trips: number[] = [];
    for (let i = 1; i <= REDEEM_FAIL_LIMIT + 2; i++) {
      const r = recordRedeemFailure(state, NOW + i);
      state = r.next;
      if (r.tripped) trips.push(i);
    }
    expect(state).toEqual(at(REDEEM_FAIL_LIMIT + 2, NOW + 1));
    expect(trips).toEqual([REDEEM_FAIL_LIMIT]);
    expect(isRedeemThrottled(state, NOW + REDEEM_FAIL_LIMIT + 3)).toBe(true);
  });

  it('keeps a valid code safe: the limit is far below what guessing a 12-character code needs', () => {
    // at most this many guesses per day, against 31^12 possible codes
    const guessesPerDay = REDEEM_FAIL_LIMIT * (24 * 60 * 60 * 1000 / W);
    expect(guessesPerDay / CODE_ALPHABET.length ** CODE_LENGTH).toBeLessThan(1e-14);
  });
});
