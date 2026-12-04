import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { addressParentKeyOf } from './household-recipient.logic';
import {
  assertProspectRecipients, emailOnlyForProspects, isProspectRecipient, prospectEmailsByKey, recordProspectMail, redactProspectAddresses,
} from './prospect-recipient';

const T = 'kring';
let store: Store;

const email = (parent: string, value: string, over: Record<string, unknown> = {}) => ({
  parentKey: parent, addressChannel: 'email', email: value, isFavorite: false, isArchived: false, tenants: [T], ...over,
});

beforeEach(() => {
  store = {
    'users/admin': { roles: { admin: true }, tenants: [T] },
    'users/priv': { roles: { privileged: true, memberAdmin: true }, tenants: [T] },
    'users/foreign': { roles: { admin: true }, tenants: ['scs'] },
    'prospects/p1': { tenants: [T], status: 'open', stage: 'new', isArchived: false },
    'prospects/p2': { tenants: [T], status: 'open', stage: 'demo', isArchived: false },
    'prospects/gone': { tenants: [T], status: 'withdrawn', stage: 'contacted', isArchived: false },
    'prospects/old': { tenants: [T], status: 'open', stage: 'new', isArchived: true },
    'prospects/silent': { tenants: [T], status: 'open', stage: 'new', isArchived: false },
    'prospects/other': { tenants: ['scs'], status: 'open', stage: 'new', isArchived: false },
    'addresses/a1': email('prospect.p1', 'first@example.ch'),
    'addresses/a2': email('prospect.p1', 'fav@example.ch', { isFavorite: true }),
    'addresses/a3': email('prospect.p2', 'p2@example.ch'),
    'addresses/a4': email('prospect.gone', 'gone@example.ch'),
    'addresses/a5': email('prospect.old', 'old@example.ch'),
    'addresses/a6': email('prospect.other', 'other@example.ch', { tenants: ['scs'] }),
    'addresses/a7': email('prospect.silent', 'archived@example.ch', { isArchived: true }),
    'addresses/a8': { parentKey: 'prospect.silent', addressChannel: 'phone', phone: '+41 44 000 00 00', isArchived: false, tenants: [T] },
  };
});

describe('isProspectRecipient', () => {
  it('names a prospect key by its prefix', () => {
    expect(isProspectRecipient('prospect.p1')).toBe(true);
    expect(isProspectRecipient('p1')).toBe(false);
    expect(isProspectRecipient('org.o1')).toBe(false);
  });

  it('keeps the prospect key as the address parent, never person.prospect.<okey>', () => {
    expect(addressParentKeyOf('prospect.p1', new Map())).toBe('prospect.p1');
  });
});

describe('prospectEmailsByKey', () => {
  it('prefers the favourite e-mail of the tenant', async () => {
    const map = await prospectEmailsByKey(fakeDb(store), T, ['prospect.p1', 'prospect.p2']);
    expect(map.get('prospect.p1')).toBe('fav@example.ch');
    expect(map.get('prospect.p2')).toBe('p2@example.ch');
  });

  it('takes no archived address, no other channel and no other tenant\'s address', async () => {
    const map = await prospectEmailsByKey(fakeDb(store), T, ['prospect.silent', 'prospect.other']);
    expect(map.size).toBe(0);
  });

  it('ignores keys that are no prospect keys', async () => {
    store['addresses/x'] = email('person.p9', 'person@example.ch');
    const map = await prospectEmailsByKey(fakeDb(store), T, ['p9', 'org.o1']);
    expect(map.size).toBe(0);
  });
});

describe('assertProspectRecipients', () => {
  const check = (uid: string, keys: string[]) => assertProspectRecipients(fakeDb(store), T, uid, keys);

  it('lets an admin of the tenant write to one prospect with an e-mail', async () => {
    await expect(check('admin', ['prospect.p1'])).resolves.toBeUndefined();
  });

  it('does nothing without a prospect key', async () => {
    await expect(check('priv', ['p1', 'org.o1'])).resolves.toBeUndefined();
  });

  it('refuses a caller who is no admin of the tenant', async () => {
    await expect(check('priv', ['prospect.p1'])).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(check('foreign', ['prospect.p1'])).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(check('nobody', ['prospect.p1'])).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('refuses two prospects, or a prospect beside other recipients', async () => {
    await expect(check('admin', ['prospect.p1', 'prospect.p2'])).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(check('admin', ['prospect.p1', 'p7'])).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('refuses a withdrawn, archived, missing or other tenant\'s prospect', async () => {
    for (const key of ['prospect.gone', 'prospect.old', 'prospect.none', 'prospect.other']) {
      await expect(check('admin', [key])).rejects.toMatchObject({ code: 'failed-precondition' });
    }
  });

  it('refuses a prospect without an e-mail', async () => {
    await expect(check('admin', ['prospect.silent'])).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});

describe('emailOnlyForProspects', () => {
  it('keeps only the e-mail channel of a prospect, and drops a prospect without it', () => {
    expect(emailOnlyForProspects([
      { personKey: 'prospect.p1', channels: ['email', 'chat', 'post'] },
      { personKey: 'prospect.p2', channels: ['post'] },
      { personKey: 'p1', channels: ['chat', 'post'] },
    ])).toEqual([
      { personKey: 'prospect.p1', channels: ['email'] },
      { personKey: 'p1', channels: ['chat', 'post'] },
    ]);
  });
});

describe('recordProspectMail', () => {
  const comments = () => Object.entries(store).filter(([path]) => path.startsWith('comments/')).map(([, doc]) => doc);

  it('writes a mail comment and moves a new prospect to contacted', async () => {
    await recordProspectMail(fakeDb(store), { tenantId: T, mailingKey: 'm1', prospectKey: 'p1', subject: 'Kring für euren Club', now: '20261204120000' });
    expect(comments()).toEqual([expect.objectContaining({
      parentKey: 'prospect.p1', tags: 'mail', description: 'E-Mail gesendet: Kring für euren Club', tenants: [T], creationDateTime: '20261204120000',
    })]);
    expect(store['prospects/p1']['stage']).toBe('contacted');
  });

  it('leaves a later stage as it is', async () => {
    await recordProspectMail(fakeDb(store), { tenantId: T, mailingKey: 'm1', prospectKey: 'p2', subject: 'S', now: '20261204120000' });
    expect(store['prospects/p2']['stage']).toBe('demo');
    expect(comments()).toHaveLength(1);
  });

  it('writes the comment once per Versand, also when it runs again', async () => {
    const args = { tenantId: T, mailingKey: 'm1', prospectKey: 'p1', subject: 'S', now: '20261204120000' };
    await recordProspectMail(fakeDb(store), args);
    store['prospects/p1'] = { ...store['prospects/p1'], stage: 'demo' };
    await recordProspectMail(fakeDb(store), args);
    expect(comments()).toHaveLength(1);
    expect(store['prospects/p1']['stage']).toBe('demo');
  });

  it('writes nothing for a prospect of another tenant', async () => {
    await recordProspectMail(fakeDb(store), { tenantId: T, mailingKey: 'm1', prospectKey: 'other', subject: 'S', now: '20261204120000' });
    expect(comments()).toHaveLength(0);
    expect(store['prospects/other']['stage']).toBe('new');
  });
});

describe('redactProspectAddresses', () => {
  it('keeps person rows and blanks only the address of prospect rows', () => {
    const rows = [
      { personKey: 'p1', name: 'Anna', email: 'anna@example.org', state: 'sent' },
      { personKey: 'prospect.x', name: 'Pia', email: 'pia@example.org', address: 'Weg 1', state: 'sent' },
    ];
    expect(redactProspectAddresses(rows)).toEqual([
      rows[0],
      { personKey: 'prospect.x', name: 'Pia', email: '', address: '', state: 'sent' },
    ]);
    expect(rows[1].email).toBe('pia@example.org');
  });

  it('leaves a row without address fields alone', () => {
    expect(redactProspectAddresses([{ personKey: 'prospect.x', channels: ['email'] }])).toEqual([{ personKey: 'prospect.x', channels: ['email'] }]);
  });
});
