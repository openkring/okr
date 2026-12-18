import { describe, expect, it } from 'vitest';
import { COMMENT_LENGTH, JOURNAL_GUEST_TAG, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { AddressModel, InvitationModel, PersonModel, PrivacyUsage } from '@okr/shared-models';
import { getPersonIndex } from '@okr/subject-person-util';
import { getAddressIndex } from '@okr/subject-address-util';
import { getInvitationIndex } from '@okr/relationship-invitation-util';

import {
  alreadyAttending,
  eventRefusal,
  guestAddressDoc,
  guestAvatar,
  guestInvitationDoc,
  guestPersonDoc,
  hasOpenInvitation,
  isJournalGuestPerson,
  mayReuseByEmail,
  normalizeEmail,
  pickExistingPerson,
  preferMember,
  validateInviteGuestInput,
  type InviteGuestInput,
} from './invite-guest.logic';

const T = 'scs';
const input: InviteGuestInput = { caleventKey: 'ev1', firstName: 'Anna', lastName: 'Muster', email: 'anna@x.ch', note: 'Hallo' };

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => {
    expect(normalizeEmail(' Anna@X.CH ')).toBe('anna@x.ch');
  });
});

describe('validateInviteGuestInput', () => {
  const ok = { caleventKey: 'ev1', firstName: ' Anna ', lastName: ' Muster ', email: ' Anna@X.ch ', note: 'Hallo' };

  it('accepts a complete input and trims names and email', () => {
    expect(validateInviteGuestInput(ok)).toEqual({ caleventKey: 'ev1', firstName: 'Anna', lastName: 'Muster', email: 'Anna@X.ch', note: 'Hallo' });
  });
  it('accepts a missing note as empty', () => {
    const { note: _note, ...rest } = ok;
    expect(validateInviteGuestInput(rest)?.note).toBe('');
  });
  it('refuses a non-object', () => {
    expect(validateInviteGuestInput(undefined)).toBeUndefined();
    expect(validateInviteGuestInput('x')).toBeUndefined();
  });
  it('refuses missing or blank names', () => {
    expect(validateInviteGuestInput({ ...ok, firstName: '' })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, lastName: '   ' })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, firstName: undefined })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, lastName: 42 })).toBeUndefined();
  });
  it('refuses names over the person-name length constant', () => {
    expect(validateInviteGuestInput({ ...ok, firstName: 'a'.repeat(SHORT_NAME_LENGTH) })).toBeDefined();
    expect(validateInviteGuestInput({ ...ok, firstName: 'a'.repeat(SHORT_NAME_LENGTH + 1) })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, lastName: 'a'.repeat(SHORT_NAME_LENGTH + 1) })).toBeUndefined();
  });
  it('refuses a bad email', () => {
    expect(validateInviteGuestInput({ ...ok, email: '' })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, email: 'anna' })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, email: 'anna@x' })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, email: 'an na@x.ch' })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, email: 'a'.repeat(200) + '@x.ch' })).toBeUndefined();
  });
  it('refuses a note over COMMENT_LENGTH', () => {
    expect(validateInviteGuestInput({ ...ok, note: 'a'.repeat(COMMENT_LENGTH) })).toBeDefined();
    expect(validateInviteGuestInput({ ...ok, note: 'a'.repeat(COMMENT_LENGTH + 1) })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, note: 7 })).toBeUndefined();
  });
  it('refuses a bad event key', () => {
    expect(validateInviteGuestInput({ ...ok, caleventKey: '' })).toBeUndefined();
    expect(validateInviteGuestInput({ ...ok, caleventKey: 'a/b' })).toBeUndefined();
  });
});

describe('pickExistingPerson', () => {
  const addr = (parentKey: string, extra: Partial<{ tenants: string[]; isArchived: boolean; addressChannel: string; isFavorite: boolean }> = {}) =>
    ({ parentKey, tenants: [T], addressChannel: 'email', ...extra });

  it('returns undefined when nothing was found', () => {
    expect(pickExistingPerson([], T)).toBeUndefined();
  });
  it('reuses a person whose stored email differs in case', () => {
    // the normalised lookup found nothing; the as-typed lookup found the mixed-case vault row
    const normalisedHits: ReturnType<typeof addr>[] = [];
    const asTypedHits = [addr('person.p1')];
    expect(pickExistingPerson([...normalisedHits, ...asTypedHits], T)).toBe('p1');
  });
  it('ignores an address of another tenant', () => {
    expect(pickExistingPerson([addr('person.p1', { tenants: ['other'] })], T)).toBeUndefined();
  });
  it('ignores an archived address', () => {
    expect(pickExistingPerson([addr('person.p1', { isArchived: true })], T)).toBeUndefined();
  });
  it('ignores a parentKey that is not person.', () => {
    expect(pickExistingPerson([addr('org.o1'), addr('p1'), addr('person.')], T)).toBeUndefined();
  });
  it('ignores an address of another channel', () => {
    expect(pickExistingPerson([addr('person.p1', { addressChannel: 'web' })], T)).toBeUndefined();
  });
  it('treats a missing channel as not email', () => {
    expect(pickExistingPerson([{ parentKey: 'person.p1', tenants: [T] }], T)).toBeUndefined();
  });
  it('picks deterministically: a favourite first, then the lowest key', () => {
    expect(pickExistingPerson([addr('person.p2'), addr('person.p1')], T)).toBe('p1');
    expect(pickExistingPerson([addr('person.p1'), addr('person.p2', { isFavorite: true })], T)).toBe('p2');
  });
});

describe('isJournalGuestPerson', () => {
  it('is true only when the tags hold the journal-guest tag', () => {
    expect(isJournalGuestPerson(JOURNAL_GUEST_TAG)).toBe(true);
    expect(isJournalGuestPerson(`@tag.guest, ${JOURNAL_GUEST_TAG}`)).toBe(true);
    expect(isJournalGuestPerson('@tag.guest')).toBe(false);
    expect(isJournalGuestPerson(undefined)).toBe(false);
    expect(isJournalGuestPerson('')).toBe(false);
  });
});

describe('preferMember', () => {
  it('prefers a person without the journal-guest tag over an earlier tagged copy', () => {
    expect(preferMember([{ key: 'g1', tags: JOURNAL_GUEST_TAG }, { key: 'm1', tags: '' }])).toBe('m1');
  });
  it('keeps the given order among members', () => {
    expect(preferMember([{ key: 'm1', tags: '@tag.guest' }, { key: 'm2', tags: undefined }])).toBe('m1');
  });
  it('falls back to a tagged person when nothing else matches', () => {
    expect(preferMember([{ key: 'g1', tags: JOURNAL_GUEST_TAG }, { key: 'g2', tags: JOURNAL_GUEST_TAG }])).toBe('g1');
  });
  it('is undefined for no candidates', () => expect(preferMember([])).toBeUndefined());
});

describe('guestPersonDoc', () => {
  const doc = guestPersonDoc(input, T);

  it('carries the guest tag key, both names and the tenant', () => {
    expect(doc['tags']).toBe('@tag.guest');
    expect(doc['firstName']).toBe('Anna');
    expect(doc['lastName']).toBe('Muster');
    expect(doc['tenants']).toEqual([T]);
    expect(doc['isArchived']).toBe(false);
  });
  it('builds the index like getPersonIndex', () => {
    const p = Object.assign(new PersonModel(T), { firstName: 'Anna', lastName: 'Muster' });
    expect(doc['index']).toBe(getPersonIndex(p));
  });
  it('hides the contact data of somebody who agreed to nothing', () => {
    expect(doc['usageEmail']).toBe(PrivacyUsage.Protected);
    expect(doc['usagePhone']).toBe(PrivacyUsage.Protected);
    expect(doc['usagePostalAddress']).toBe(PrivacyUsage.Protected);
  });
  it('has no okey field and no undefined values', () => {
    expect('okey' in doc).toBe(false);
    expect(Object.values(doc).some((v) => v === undefined)).toBe(false);
  });
  it('is a plain object (the Admin SDK rejects class instances)', () => {
    expect(Object.getPrototypeOf(doc)).toBe(Object.prototype);
  });
});

describe('guestAddressDoc', () => {
  const doc = guestAddressDoc('p9', { ...input, email: 'Anna@X.CH' }, T);

  it('is the favourite email of the person', () => {
    expect(doc['addressChannel']).toBe('email');
    expect(doc['email']).toBe('anna@x.ch');
    expect(doc['parentKey']).toBe('person.p9');
    expect(doc['isFavorite']).toBe(true);
    expect(doc['isArchived']).toBe(false);
    expect(doc['tenants']).toEqual([T]);
  });
  it('builds the index like getAddressIndex', () => {
    const a = Object.assign(new AddressModel(T), { addressChannel: 'email', email: 'anna@x.ch', parentKey: 'person.p9' });
    expect(doc['index']).toBe(getAddressIndex(a, 'Anna Muster'));
  });
  it('has no okey field and no undefined values', () => {
    expect('okey' in doc).toBe(false);
    expect(Object.values(doc).some((v) => v === undefined)).toBe(false);
  });
});

describe('guestInvitationDoc', () => {
  const doc = guestInvitationDoc({
    personKey: 'p9',
    i: input,
    inviter: { key: 'me', firstName: 'Bruno', lastName: 'Kaiser' },
    event: { okey: 'ev1', name: 'Sitzung', startDate: '20261210' },
    tenantId: T,
    now: '20261201101500',
  });

  it('matches the fields the app writes in invitePersons', () => {
    expect(doc).toMatchObject({
      tenants: [T],
      isArchived: false,
      inviteeKey: 'p9',
      inviteeFirstName: 'Anna',
      inviteeLastName: 'Muster',
      inviterKey: 'me',
      inviterFirstName: 'Bruno',
      inviterLastName: 'Kaiser',
      caleventKey: 'ev1',
      name: 'Sitzung',
      date: '20261210',
      notes: 'Hallo',
      state: 'pending',
      sentAt: '20261201101500',
    });
  });
  it('uses the same index format', () => {
    const expected = new InvitationModel(T);
    expected.inviteeFirstName = doc['inviteeFirstName'] as string;
    expected.inviteeLastName = doc['inviteeLastName'] as string;
    expected.date = doc['date'] as string;
    expected.name = doc['name'] as string;
    expect(doc['index']).toBe(getInvitationIndex(expected));
  });
  it('has no okey field and no undefined values', () => {
    expect('okey' in doc).toBe(false);
    expect(Object.values(doc).some((v) => v === undefined)).toBe(false);
  });
});

describe('guestAvatar', () => {
  it('is a person avatar with the typed names', () => {
    expect(guestAvatar('p9', input)).toMatchObject({ key: 'p9', name1: 'Anna', name2: 'Muster', modelType: 'person' });
  });
});

describe('eventRefusal', () => {
  const today = '20261201';
  const ev = { tenants: [T], startDate: '20261210', endDate: '', isArchived: false, state: 'definitive' };

  it('lets an upcoming event of the tenant through', () => {
    expect(eventRefusal(ev, T, today)).toBeUndefined();
  });
  it('lets an event of today through', () => {
    expect(eventRefusal({ ...ev, startDate: today }, T, today)).toBeUndefined();
  });
  it('refuses a missing event, another tenant, archived, cancelled or locked as not-allowed', () => {
    expect(eventRefusal(undefined, T, today)).toBe('not-allowed');
    expect(eventRefusal({ ...ev, tenants: ['other'] }, T, today)).toBe('not-allowed');
    expect(eventRefusal(ev, '', today)).toBe('not-allowed');
    expect(eventRefusal({ ...ev, isArchived: true }, T, today)).toBe('not-allowed');
    expect(eventRefusal({ ...ev, state: 'cancelled' }, T, today)).toBe('not-allowed');
    expect(eventRefusal({ ...ev, isLocked: true }, T, today)).toBe('not-allowed');
  });
  it('refuses an event that has ended as event-over', () => {
    expect(eventRefusal({ ...ev, startDate: '20261130' }, T, today)).toBe('event-over');
  });
  it('reads a multi-day event by its last day', () => {
    expect(eventRefusal({ ...ev, startDate: '20261128', endDate: '20261202' }, T, today)).toBeUndefined();
    expect(eventRefusal({ ...ev, startDate: '20261128', endDate: '20261130' }, T, today)).toBe('event-over');
  });
});

describe('hasOpenInvitation', () => {
  it('counts a non-archived invitation of the tenant', () => {
    expect(hasOpenInvitation([{ isArchived: false, tenants: [T] }], T)).toBe(true);
    expect(hasOpenInvitation([{ tenants: [T] }], T)).toBe(true);
  });
  it('ignores archived invitations and those of another tenant', () => {
    expect(hasOpenInvitation([{ isArchived: true, tenants: [T] }, { tenants: ['other'] }], T)).toBe(false);
    expect(hasOpenInvitation([], T)).toBe(false);
  });
});

describe('mayReuseByEmail', () => {
  it('lets the vault readers reuse a person: privileged, admin, memberAdmin', () => {
    expect(mayReuseByEmail({ privileged: true })).toBe(true);
    expect(mayReuseByEmail({ admin: true })).toBe(true);
    expect(mayReuseByEmail({ memberAdmin: true })).toBe(true);
  });
  it('refuses everybody else, including event admins and group admins', () => {
    expect(mayReuseByEmail({ registered: true, eventAdmin: true, groupAdmin: true })).toBe(false);
    expect(mayReuseByEmail({})).toBe(false);
    expect(mayReuseByEmail(undefined)).toBe(false);
    expect(mayReuseByEmail('admin')).toBe(false);
  });
  it('counts only a role that is exactly true', () => {
    expect(mayReuseByEmail({ privileged: 'true', admin: 1 })).toBe(false);
  });
});

describe('alreadyAttending', () => {
  const attendees = [{ person: { key: 'p1' }, state: 'accepted' }, { person: { key: 'p2' }, state: 'invited' }];
  it('finds a person already on the event, whatever the state', () => {
    expect(alreadyAttending(attendees, 'p1')).toBe(true);
    expect(alreadyAttending(attendees, 'p2')).toBe(true);
  });
  it('is false for anybody else and for an empty list', () => {
    expect(alreadyAttending(attendees, 'p3')).toBe(false);
    expect(alreadyAttending(undefined, 'p1')).toBe(false);
    expect(alreadyAttending(attendees, '')).toBe(false);
  });
});
