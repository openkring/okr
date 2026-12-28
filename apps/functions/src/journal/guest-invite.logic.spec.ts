import { describe, expect, it } from 'vitest';

import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';

import { INVITES_PER_AUTHOR_PER_DAY, inviteName, isLivePerson, isReleasedGuest, linkedGuestCandidates, mayRelease, normalizeEmail, parseInvite, shutOutGuests } from './guest-invite.logic';

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => expect(normalizeEmail('  Anna@Example.CH ')).toBe('anna@example.ch'));
  it('refuses a malformed address', () => {
    expect(normalizeEmail('anna@')).toBeUndefined();
    expect(normalizeEmail('')).toBeUndefined();
    expect(normalizeEmail('a b@example.ch')).toBeUndefined();
  });
});

describe('parseInvite', () => {
  const ok = { email: ' Anna@Example.ch ', firstName: ' Anna ', lastName: 'Muster' };
  it('trims, and keeps the typed spelling beside the normalized one', () => {
    expect(parseInvite({ ...ok, tenants: ['x'] })).toEqual({ typed: 'Anna@Example.ch', email: 'anna@example.ch', firstName: 'Anna', lastName: 'Muster' });
  });
  it('refuses a missing or malformed field', () => {
    for (const bad of [undefined, { ...ok, email: 'anna' }, { ...ok, firstName: ' ' }, { ...ok, lastName: 5 }]) expect(parseInvite(bad)).toBeUndefined();
  });
});

describe('shutOutGuests', () => {
  const now = '2026-12-27T12:00:00.000Z';
  it('names those without a working link, once each', () => {
    expect(shutOutGuests([
      { personKey: 'in', linkCode: 'a' },
      { personKey: 'blocked', linkCode: 'b', revokedAt: '2026-12-01T00:00:00.000Z' },
      { personKey: 'blocked', linkCode: 'c', revokedAt: '2026-12-02T00:00:00.000Z' },
      { personKey: 'expired', linkCode: 'd', expiresAt: '2026-12-26T00:00:00.000Z' },
      { personKey: 'renewed', linkCode: 'e', revokedAt: '2026-12-01T00:00:00.000Z' },
      { personKey: 'renewed', linkCode: 'f' },
    ], now)).toEqual(['blocked', 'expired']);
  });
});

describe('INVITES_PER_AUTHOR_PER_DAY', () => {
  it('is 20', () => expect(INVITES_PER_AUTHOR_PER_DAY).toBe(20));
});

describe('mayRelease', () => {
  const ok = { tags: `x,${JOURNAL_GUEST_TAG}`, hasUser: false, liveMembership: false, linkHere: 'revoked' as const, linkInOtherJournal: false };
  it('allows an unused tagged guest whose link here is revoked', () => expect(mayRelease(ok)).toBe(true));
  it('refuses without the tag', () => expect(mayRelease({ ...ok, tags: 'x' })).toBe(false));
  it('refuses without any tags', () => expect(mayRelease({ ...ok, tags: undefined })).toBe(false));
  it('refuses a person with a user doc', () => expect(mayRelease({ ...ok, hasUser: true })).toBe(false));
  it('refuses a live membership', () => expect(mayRelease({ ...ok, liveMembership: true })).toBe(false));
  it('refuses while the link here is live', () => expect(mayRelease({ ...ok, linkHere: 'live' })).toBe(false));
  it('refuses a link in another journal', () => expect(mayRelease({ ...ok, linkInOtherJournal: true })).toBe(false));
  it('refuses a person with no link here', () => expect(mayRelease({ ...ok, linkHere: 'none' })).toBe(false));
});

describe('isLivePerson / isReleasedGuest', () => {
  const guest = { tenants: ['bkg'], tags: JOURNAL_GUEST_TAG };
  it('a live guest of the tenant may get a link', () => {
    expect(isLivePerson(guest, 'bkg')).toBe(true);
    expect(isReleasedGuest(guest, 'bkg')).toBe(false);
  });
  it('a released guest may not: archived, or detached from the tenant', () => {
    for (const gone of [{ ...guest, isArchived: true }, { ...guest, tenants: ['scs'] }]) {
      expect(isLivePerson(gone, 'bkg')).toBe(false);
      expect(isReleasedGuest(gone, 'bkg')).toBe(true);
    }
  });
  it('an archived member is no released guest', () => expect(isReleasedGuest({ tenants: ['bkg'], tags: '', isArchived: true }, 'bkg')).toBe(false));
  it('a missing person is not live', () => expect(isLivePerson(undefined, 'bkg')).toBe(false));
});

describe('inviteName', () => {
  it('trims and bounds', () => {
    expect(inviteName('  Anna ')).toBe('Anna');
    expect(inviteName('   ')).toBeUndefined();
    expect(inviteName('x'.repeat(101))).toBeUndefined();
    expect(inviteName(3)).toBeUndefined();
  });
});

describe('linkedGuestCandidates', () => {
  const T = 'scs';
  const addr = (parentKey: string, extra: Record<string, unknown> = {}) => ({ parentKey, tenants: [T], addressChannel: 'email', ...extra });
  const links = [{ personKey: 'p2', revokedAt: '2027-01-01T00:00:00Z' }, { personKey: 'p3' }];

  it('only a person holding a link in this journal is a candidate', () => {
    expect(linkedGuestCandidates([addr('person.p1')], links, T)).toEqual([]);
  });
  it('a live link holder comes before one whose link was revoked', () => {
    expect(linkedGuestCandidates([addr('person.p2'), addr('person.p3')], links, T)).toEqual(['p3', 'p2']);
  });
  it('ignores archived, foreign-tenant and non-email rows; each person once', () => {
    expect(linkedGuestCandidates([addr('person.p3', { isArchived: true }), addr('person.p3', { tenants: ['x'] }), addr('person.p3', { addressChannel: 'phone' })], links, T)).toEqual([]);
    expect(linkedGuestCandidates([addr('person.p3'), addr('person.p3')], links, T)).toEqual(['p3']);
  });
});
