import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  type Doc = Record<string, unknown>;
  const store = new Map<string, Doc>();
  const emails = new Map<string, string>();
  const state = { linkWrites: 0 };
  const snap = (path: string) => ({ id: path.split('/').pop() as string, exists: store.has(path), data: () => store.get(path) });
  const ref = (path: string) => ({ path, get: async () => snap(path) });
  const collection = (path: string) => ({
    doc: (id: string) => ref(`${path}/${id}`),
    where: (field: string, op: string, value: unknown) => ({
      get: async () => ({ docs: [...store.keys()].filter((p) => p.startsWith(`${path}/`) && (op === 'in' ? (value as unknown[]).includes(store.get(p)?.[field]) : store.get(p)?.[field] === value)).map(snap) }),
    }),
  });
  const db = {
    collection, doc: ref,
    getAll: async (...refs: { path: string }[]) => refs.map((r) => snap(r.path)),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      get: (r: { get: () => Promise<unknown> }) => r.get(),
      getAll: async (...refs: { path: string }[]) => refs.map((r) => snap(r.path)),
      set: (r: { path: string }, data: Doc) => { state.linkWrites++; store.set(r.path, { ...store.get(r.path), ...data }); },
    }),
  };
  return { store, emails, state, db };
});

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => h.db,
}));
vi.mock('../security/denials', () => ({ recordDenial: async () => undefined }));
vi.mock('./journal-auth', () => ({ requireJournalAuthor: async () => ({ uid: 'u1', personKey: 'bruno', tenantId: 't1', journalKey: 'j1' }) }));
vi.mock('../calendar/deliver', () => ({ tenantLinks: async () => ({ appUrl: 'https://t1.example' }) }));
vi.mock('../workflow/firestore-deps', () => ({ createFirestoreDeps: () => ({ emailFor: async (key: string) => h.emails.get(key) ?? '' }) }));
const mail = vi.hoisted(() => ({ queueInviteMail: vi.fn() }));
vi.mock('./guest-invite', async (importOriginal) => ({ ...(await importOriginal<typeof import('./guest-invite')>()), queueInviteMail: mail.queueInviteMail }));

import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';
import { manageJournalGuest } from './guest';
import { GROUP_MEMBERS_MAX, GroupGuestsResult } from './guest-group';

const LINKS = 'journals/j1/private/guestLinks';
const addGroup = (groupKey: unknown = 'crew') =>
  manageJournalGuest.run({ app: {}, auth: { uid: 'u1' }, data: { journalKey: 'j1', action: 'addGroup', groupKey } } as never) as Promise<unknown> as Promise<GroupGuestsResult>;
const person = (key: string, extra: Record<string, unknown> = {}, email = `${key}@example.ch`) => {
  h.store.set(`persons/${key}`, { firstName: key, lastName: 'Muster', gender: 'female', tags: '', tenants: ['t1'], isArchived: false, ...extra });
  h.emails.set(key, email);
};
const member = (key: string, extra: Record<string, unknown> = {}) => h.store.set(`memberships/${h.store.size}`, {
  memberKey: key, memberModelType: 'person', memberIsDeceased: false, orgKey: 'crew', orgModelType: 'group', tenants: ['t1'], isArchived: false, dateOfExit: '99991231', ...extra,
});
const setGuests = (...keys: string[]) => h.store.set('journals/j1', { ...h.store.get('journals/j1'), guests: keys.map((key) => ({ person: { key } })) });
const links = () => (h.store.get(LINKS)?.['links'] ?? []) as { personKey: string; linkCode: string; revokedAt?: string }[];

beforeEach(() => {
  h.store.clear();
  h.emails.clear();
  h.state.linkWrites = 0;
  mail.queueInviteMail.mockClear();
  h.store.set('journals/j1', { title: 'Reise', authorKeys: ['bruno'], tenants: ['t1'], guests: [] });
  for (const key of ['bruno', 'anna', 'ben']) { person(key); member(key); }
});

describe('manageJournalGuest addGroup', () => {
  it('links every member in one write, without a mail and without an email in the answer', async () => {
    expect(await addGroup()).toEqual({
      guests: [{ personKey: 'anna', firstName: 'anna', lastName: 'Muster', gender: 'female' }, { personKey: 'ben', firstName: 'ben', lastName: 'Muster', gender: 'female' }],
      already: 0, noEmail: 0, blocked: 0,
    });
    expect(links().map((l) => l.personKey)).toEqual(['anna', 'ben']);
    expect(new Set(links().map((l) => l.linkCode)).size).toBe(2);
    expect(h.state.linkWrites).toBe(1);
    expect(mail.queueInviteMail).not.toHaveBeenCalled();
  });

  it('adds nothing in a second run', async () => {
    const first = await addGroup();
    setGuests(...first.guests.map((g) => g.personKey));
    const before = links();
    expect(await addGroup()).toEqual({ guests: [], already: 2, noEmail: 0, blocked: 0 });
    expect(links()).toEqual(before);
    expect(h.state.linkWrites).toBe(1);
  });

  it('keeps the link of a member whose guest record is missing', async () => {
    h.store.set(LINKS, { links: [{ personKey: 'anna', linkCode: 'a'.repeat(32) }] });
    expect((await addGroup()).guests.map((g) => g.personKey)).toEqual(['anna', 'ben']);
    expect(links().filter((l) => l.personKey === 'anna')).toEqual([{ personKey: 'anna', linkCode: 'a'.repeat(32) }]);
  });

  it('leaves a blocked guest on the list blocked', async () => {
    const blocked = { personKey: 'anna', linkCode: 'a'.repeat(32), revokedAt: '2026-12-01T00:00:00.000Z' };
    h.store.set(LINKS, { links: [blocked] });
    setGuests('anna');
    expect((await addGroup()).already).toBe(1);
    expect(links().filter((l) => l.personKey === 'anna')).toEqual([blocked]);
  });

  it('does not let a removed guest in again', async () => {
    const revoked = { personKey: 'anna', linkCode: 'a'.repeat(32), revokedAt: '2026-12-01T00:00:00.000Z' };
    h.store.set(LINKS, { links: [revoked] });
    const result = await addGroup();
    expect(result.guests.map((g) => g.personKey)).toEqual(['ben']);
    expect(result).toMatchObject({ already: 0, noEmail: 0, blocked: 1 });
    expect(links().filter((l) => l.personKey === 'anna')).toEqual([revoked]);
  });

  it('does not let a removed guest in again who had been invited by email', async () => {
    person('small', { tags: JOURNAL_GUEST_TAG, isArchived: true });
    h.store.set('addresses/a1', { parentKey: 'person.small', addressChannel: 'email', email: 'ANNA@example.ch ', isArchived: true, tenants: ['t1'] });
    h.store.set(LINKS, { links: [{ personKey: 'small', linkCode: 'a'.repeat(32), revokedAt: '2026-12-01T00:00:00.000Z' }] });
    expect(await addGroup()).toMatchObject({ guests: [{ personKey: 'ben' }], already: 0, blocked: 1 });
    expect(links().map((l) => l.personKey)).toEqual(['small', 'ben']);
  });

  it('adds a member who shares an address with a removed member', async () => {
    person('carl', {}, 'anna@example.ch');
    h.store.set('addresses/a1', { parentKey: 'person.carl', addressChannel: 'email', email: 'anna@example.ch', isArchived: false, tenants: ['t1'] });
    h.store.set(LINKS, { links: [{ personKey: 'carl', linkCode: 'a'.repeat(32), revokedAt: '2026-12-01T00:00:00.000Z' }] });
    expect(await addGroup()).toMatchObject({ guests: [{ personKey: 'anna' }, { personKey: 'ben' }], blocked: 0 });
  });

  it('adds a guest again who got a new link after a blocked one', async () => {
    h.store.set(LINKS, { links: [{ personKey: 'anna', linkCode: 'a'.repeat(32), revokedAt: '2026-12-01T00:00:00.000Z' }, { personKey: 'anna', linkCode: 'b'.repeat(32) }] });
    expect(await addGroup()).toMatchObject({ guests: [{ personKey: 'anna' }, { personKey: 'ben' }], blocked: 0 });
  });

  it('knows a member who was invited by email', async () => {
    person('small', { tags: JOURNAL_GUEST_TAG }, 'ANNA@example.ch');
    setGuests('small');
    const result = await addGroup();
    expect(result.guests.map((g) => g.personKey)).toEqual(['ben']);
    expect(result.already).toBe(1);
  });

  it('leaves out and counts a member without an email', async () => {
    h.emails.set('ben', '');
    const result = await addGroup();
    expect(result.guests.map((g) => g.personKey)).toEqual(['anna']);
    expect(result.noEmail).toBe(1);
  });

  it('skips who is no current member of this group in this tenant', async () => {
    for (const key of ['left', 'org', 'foreign', 'gone', 'dead', 'robot', 'moved']) person(key);
    member('left', { dateOfExit: '20200101' });
    member('org', { orgModelType: 'org' });
    member('foreign', { tenants: ['t2'] });
    person('gone', { isArchived: true }); member('gone');
    person('dead', { isDeceased: true }); member('dead');
    person('robot', { isSystem: true }); member('robot');
    person('moved', { tenants: ['t2'] }); member('moved');
    member('missing');
    expect(await addGroup()).toMatchObject({ guests: [{ personKey: 'anna' }, { personKey: 'ben' }], already: 0, noEmail: 0 });
  });

  it('writes nothing for a group without members', async () => {
    expect(await addGroup('empty')).toEqual({ guests: [], already: 0, noEmail: 0, blocked: 0 });
    expect(h.state.linkWrites).toBe(0);
  });

  it('refuses a missing group key and a far too large group', async () => {
    await expect(addGroup('')).rejects.toThrow('groupKey');
    await expect(addGroup(7)).rejects.toThrow('groupKey');
    for (let i = 0; i <= GROUP_MEMBERS_MAX; i++) member(`m${i}`);
    await expect(addGroup()).rejects.toThrow('group-too-large');
  });
});
