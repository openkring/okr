import { describe, expect, it } from 'vitest';

import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';

import { customEntryAllowed, isJournalGuestPerson } from './person-select.util';

describe('customEntryAllowed', () => {
  it('as email: a name is not offered', () => {
    expect(customEntryAllowed('Anna', 'email', 4)).toBe(false);
    expect(customEntryAllowed('Anna Muster', 'email', 4)).toBe(false);
  });

  it('as email: an address is offered, surrounding spaces ignored', () => {
    expect(customEntryAllowed(' anna@example.ch ', 'email', 4)).toBe(true);
  });

  it('as email: half an address is not offered', () => {
    expect(customEntryAllowed('anna@example', 'email', 4)).toBe(false);
    expect(customEntryAllowed('anna @example.ch', 'email', 4)).toBe(false);
  });

  it('as name: the length rule, counted on the normalised term', () => {
    expect(customEntryAllowed('Ann', 'name', 4)).toBe(false);
    expect(customEntryAllowed('Anna', 'name', 4)).toBe(true);
    expect(customEntryAllowed('  A   n  ', 'name', 4)).toBe(false);
    expect(customEntryAllowed('anna@example.ch', 'name', 4)).toBe(true);
  });
});

describe('isJournalGuestPerson', () => {
  it('finds the tag in the comma-separated list', () => {
    expect(isJournalGuestPerson(JOURNAL_GUEST_TAG)).toBe(true);
    expect(isJournalGuestPerson(`@tag.guest, ${JOURNAL_GUEST_TAG}`)).toBe(true);
  });

  it('is false without the tag, and for missing tags', () => {
    expect(isJournalGuestPerson('@tag.guest')).toBe(false);
    expect(isJournalGuestPerson(`${JOURNAL_GUEST_TAG}-x`)).toBe(false);
    expect(isJournalGuestPerson('')).toBe(false);
    expect(isJournalGuestPerson(undefined)).toBe(false);
  });
});
