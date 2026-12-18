import { describe, expect, it } from 'vitest';

import { INVITES_PER_AUTHOR_PER_DAY, inviteAllowed, inviteName, nextInviteLog, normalizeEmail, sameEmail } from './guest-invite.logic';

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => expect(normalizeEmail('  Anna@Example.CH ')).toBe('anna@example.ch'));
  it('refuses a malformed address', () => {
    expect(normalizeEmail('anna@')).toBeUndefined();
    expect(normalizeEmail('')).toBeUndefined();
    expect(normalizeEmail('a b@example.ch')).toBeUndefined();
  });
});

describe('sameEmail', () => {
  it('matches an existing address case- and space-insensitively', () => expect(sameEmail(' ANNA@example.ch', 'anna@Example.ch ')).toBe(true));
  it('differs for another address', () => expect(sameEmail('anna@example.ch', 'bob@example.ch')).toBe(false));
  it('never matches a malformed one', () => expect(sameEmail('x', 'x')).toBe(false));
});

describe('inviteAllowed', () => {
  it('allows the first of the day', () => expect(inviteAllowed(undefined, '2026-12-18')).toBe(true));
  it('refuses at the limit', () => expect(inviteAllowed({ day: '2026-12-18', count: INVITES_PER_AUTHOR_PER_DAY }, '2026-12-18')).toBe(false));
  it('allows below the limit', () => expect(inviteAllowed({ day: '2026-12-18', count: 19 }, '2026-12-18')).toBe(true));
  it('starts over on a new day', () => expect(inviteAllowed({ day: '2026-12-17', count: 20 }, '2026-12-18')).toBe(true));
});

describe('nextInviteLog', () => {
  it('counts up on the same day, restarts on another', () => {
    expect(nextInviteLog(undefined, '2026-12-18')).toEqual({ day: '2026-12-18', count: 1 });
    expect(nextInviteLog({ day: '2026-12-18', count: 4 }, '2026-12-18')).toEqual({ day: '2026-12-18', count: 5 });
    expect(nextInviteLog({ day: '2026-12-17', count: 20 }, '2026-12-18')).toEqual({ day: '2026-12-18', count: 1 });
  });
});

describe('inviteName', () => {
  it('trims and bounds', () => {
    expect(inviteName('  Anna ')).toBe('Anna');
    expect(inviteName('   ')).toBeUndefined();
    expect(inviteName('x'.repeat(31))).toBeUndefined();
    expect(inviteName(3)).toBeUndefined();
  });
});
