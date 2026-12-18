import { describe, expect, it } from 'vitest';

import { decideRedeem, generateHandoffCode, handoffId, isHandoffCode, pickTargetAccount, type HandoffDoc } from './tenant-handoff.logic';

describe('handoff code', () => {
  it('is 43 base64url characters and passes the format check', () => {
    const code = generateHandoffCode();
    expect(isHandoffCode(code)).toBe(true);
    expect(generateHandoffCode()).not.toBe(code);
  });

  it('rejects anything else', () => {
    expect(isHandoffCode(undefined)).toBe(false);
    expect(isHandoffCode('short')).toBe(false);
    expect(isHandoffCode('a'.repeat(42) + '=')).toBe(false);
  });

  it('is stored by its sha256 only', () => {
    const code = generateHandoffCode();
    expect(handoffId(code)).toMatch(/^[0-9a-f]{64}$/);
    expect(handoffId(code)).not.toContain(code);
  });
});

describe('pickTargetAccount', () => {
  const accounts = [{ uid: 'u-scs', tenants: ['scs'] }, { uid: 'u-kring', tenants: ['kring'] }];

  it('picks the person\'s one login in the target tenant', () => {
    expect(pickTargetAccount(accounts, 'kring')).toEqual({ ok: true, uid: 'u-kring', tenantId: 'kring' });
  });

  it('refuses a tenant without a login, a malformed id and two logins in one tenant', () => {
    expect(pickTargetAccount(accounts, 'bkg')).toEqual({ ok: false, code: 'not-found' });
    expect(pickTargetAccount(accounts, '../x')).toEqual({ ok: false, code: 'invalid-argument' });
    expect(pickTargetAccount(accounts, undefined)).toEqual({ ok: false, code: 'invalid-argument' });
    expect(pickTargetAccount([...accounts, { uid: 'u-kring2', tenants: ['kring'] }], 'kring')).toEqual({ ok: false, code: 'failed-precondition' });
  });
});

describe('decideRedeem', () => {
  const stored: HandoffDoc = { uid: 'u-kring', tenantId: 'kring', fromUid: 'u-scs', createdAt: 0, expiresAt: 1000 };
  const ok = { stored, tenantId: 'kring', userDoc: { tenants: ['kring'], isArchived: false }, authDisabled: false, now: 500 };

  it('signs in to the stored login', () => {
    expect(decideRedeem(ok)).toEqual({ ok: true, uid: 'u-kring' });
  });

  it('refuses an unknown, expired or wrong-tenant code', () => {
    expect(decideRedeem({ ...ok, stored: undefined }).ok).toBe(false);
    expect(decideRedeem({ ...ok, now: 1000 })).toEqual({ ok: false, code: 'deadline-exceeded' });
    expect(decideRedeem({ ...ok, tenantId: 'scs' })).toEqual({ ok: false, code: 'failed-precondition' });
  });

  it('refuses a login that was archived, moved or disabled since', () => {
    expect(decideRedeem({ ...ok, userDoc: undefined }).ok).toBe(false);
    expect(decideRedeem({ ...ok, userDoc: { tenants: ['kring'], isArchived: true } }).ok).toBe(false);
    expect(decideRedeem({ ...ok, userDoc: { tenants: ['scs'] } }).ok).toBe(false);
    expect(decideRedeem({ ...ok, authDisabled: true }).ok).toBe(false);
    expect(decideRedeem({ ...ok, authDisabled: undefined }).ok).toBe(false);
  });
});
