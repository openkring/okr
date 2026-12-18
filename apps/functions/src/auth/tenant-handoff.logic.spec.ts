import { describe, expect, it } from 'vitest';

import {
  decideRedeem, generateHandoffCode, handoffId, isHandoffCode, linkedLogins, linkId, newLink, pickTargetAccount, type HandoffDoc,
} from './tenant-handoff.logic';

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

describe('login links', () => {
  const emails = new Map([['a', 'a@x.ch'], ['b', 'b@x.ch'], ['c', 'c@login.x.ch'], ['d', 'd@x.ch']]);

  it('has one id for both directions', () => {
    expect(linkId('b', 'a')).toBe(linkId('a', 'b'));
  });

  it('reaches nothing without links', () => {
    expect([...linkedLogins('a', [], emails)]).toEqual(['a']);
  });

  it('is transitive', () => {
    const links = [newLink('a', 'b', 'p', emails, 0), newLink('c', 'b', 'p', emails, 0)];
    expect([...linkedLogins('a', links, emails)].sort()).toEqual(['a', 'b', 'c']);
    expect(linkedLogins('c', links, emails).has('a')).toBe(true);
    expect(linkedLogins('a', links, emails).has('d')).toBe(false);
  });

  it('ends when an email changes on either side (case and blanks do not count)', () => {
    const links = [newLink('a', 'b', 'p', emails, 0)];
    expect(linkedLogins('a', links, new Map(emails).set('b', ' B@X.CH ')).has('b')).toBe(true);
    expect(linkedLogins('a', links, new Map(emails).set('b', 'attacker@evil.ch')).has('b')).toBe(false);
    expect(linkedLogins('a', links, new Map(emails).set('a', 'attacker@evil.ch')).has('b')).toBe(false);
  });

  it('ends when a login is gone', () => {
    const links = [newLink('a', 'b', 'p', emails, 0)];
    const withoutB = new Map(emails);
    withoutB.delete('b');
    expect(linkedLogins('a', links, withoutB).has('b')).toBe(false);
  });

  it('does not let a broken link carry the chain on', () => {
    const links = [newLink('a', 'b', 'p', emails, 0), newLink('b', 'c', 'p', emails, 0)];
    expect(linkedLogins('a', links, new Map(emails).set('b', 'new@x.ch')).has('c')).toBe(false);
  });
});
