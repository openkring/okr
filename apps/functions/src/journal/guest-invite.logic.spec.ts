import { describe, expect, it } from 'vitest';

import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';

import { INVITES_PER_AUTHOR_PER_DAY, inviteName, mayRelease, normalizeEmail } from './guest-invite.logic';

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => expect(normalizeEmail('  Anna@Example.CH ')).toBe('anna@example.ch'));
  it('refuses a malformed address', () => {
    expect(normalizeEmail('anna@')).toBeUndefined();
    expect(normalizeEmail('')).toBeUndefined();
    expect(normalizeEmail('a b@example.ch')).toBeUndefined();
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

describe('inviteName', () => {
  it('trims and bounds', () => {
    expect(inviteName('  Anna ')).toBe('Anna');
    expect(inviteName('   ')).toBeUndefined();
    expect(inviteName('x'.repeat(31))).toBeUndefined();
    expect(inviteName(3)).toBeUndefined();
  });
});
