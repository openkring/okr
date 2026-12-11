import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ db: undefined as unknown, blockOn: ['la21', 't2'] as string[] }));

vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_o: unknown, h: unknown) => h,
  HttpsError: class HttpsError extends Error { constructor(public code: string, m: string) { super(m); } },
}));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => state.db }));
vi.mock('@okr/shared-util-functions', () => ({ checkAppCheckToken: vi.fn(), checkAuthentication: vi.fn() }));
vi.mock('../contacts-dav/dav-auth', () => ({
  tenantFeatures: vi.fn(async (_db: unknown, tenantId: string) => new Set(state.blockOn.includes(tenantId) ? ['newsletter'] : [])),
}));

import { fakeDb, Store } from '../credit/testing/credit-fake-db';
import { addNewsletterSubscriber, getNewsletterIssue, listNewsletterIssues, saveNewsletter, subscribeNewsletter } from './manage';

const T = 'la21';
type Callable = (r: unknown) => Promise<unknown>;
const call = (fn: unknown, uid: string, data: unknown) => (fn as Callable)({ auth: { uid }, data });

let store: Store;
const subsOf = (personKey: string, groupKey: string) => Object.entries(store)
  .filter(([p, d]) => p.startsWith('newsletterSubscriptions/') && d['personKey'] === personKey && d['groupKey'] === groupKey)
  .map(([, d]) => d);
const snapshot = () => JSON.stringify(store);

beforeEach(() => {
  state.blockOn = [T, 't2'];
  store = {
    'orgs/la21': { name: 'Lokale Agenda 21', tenants: [T] },
    // an org newsletter (tenant scope), a legacy one with only admins[], a group newsletter (group scope)
    'groups/nl1': { name: 'Dorfnews', kind: 'newsletter', newsletterScope: 'tenant', parentModelType: 'org', parentKey: T, tenants: [T], admins: [], adminKeys: [], isArchived: false },
    'groups/legacy': { name: 'Alt', kind: 'newsletter', parentModelType: 'org', parentKey: T, tenants: [T], admins: [{ key: 'ladm' }], isArchived: false },
    'groups/g1': { name: 'Chor', kind: 'group', tenants: [T], memberKeys: ['mem', 'gadm'], admins: [{ key: 'gadm' }], adminKeys: ['gadm'], hasNewsletter: true },
    'groups/g1-newsletter': { name: 'Chor', kind: 'newsletter', newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1', parentName: 'Chor', tenants: [T], admins: [], adminKeys: [], isArchived: false },
    'groups/other': { name: 'Fremd', kind: 'newsletter', newsletterScope: 'tenant', parentModelType: 'org', parentKey: 't2', tenants: ['t2'], admins: [], adminKeys: [], isArchived: false },
    'groups/plain': { name: 'Turnen', kind: 'group', tenants: [T], memberKeys: [] },
    'persons/mem': { firstName: 'Mia', lastName: 'Mitglied', tenants: [T] },
    'persons/out': { firstName: 'Otto', lastName: 'Aussen', tenants: [T] },
    'persons/gadm': { firstName: 'Gabi', lastName: 'Admin', tenants: [T] },
    'persons/foreign': { firstName: 'Fritz', lastName: 'Fremd', tenants: ['t2'] },
    'users/mem': { personKey: 'mem', tenants: [T], roles: {} },
    'users/out': { personKey: 'out', tenants: [T], roles: {} },
    'users/gadm': { personKey: 'gadm', tenants: [T], roles: {} },
    'users/ladm': { personKey: 'ladm', tenants: [T], roles: {} },
    'users/ca': { personKey: 'ca', tenants: [T], roles: { contentAdmin: true } },
    'users/ma': { personKey: 'ma', tenants: [T], roles: { memberAdmin: true } },
    'users/t2admin': { personKey: 'x2', tenants: ['t2'], roles: { admin: true } },
    'notices/n1': { subject: 'Ausgabe 1', sentAt: '20260101120000', newsletterGroupKey: 'nl1', tenants: [T], body: '<p>Hallo</p>', recipients: ['p9'], senderName: 'info@la21.ch' },
    'notices/n2': { subject: 'Ausgabe 2', sentAt: '20261201120000', newsletterGroupKey: 'nl1', tenants: [T] },
    'notices/n3': { subject: 'Andere', sentAt: '20261202120000', newsletterGroupKey: 'legacy', tenants: [T] },
    'notices/n4': { subject: 'Fremd', sentAt: '20261202120000', newsletterGroupKey: 'nl1', tenants: ['t2'] },
    // mem subscribed to nl1 in November: n1 predates the subscription
    'newsletterSubscriptions/s1': { personKey: 'mem', groupKey: 'nl1', tenants: [T], dateOfEntry: '20261101', dateOfExit: '', isArchived: false },
  };
  state.db = fakeDb(store);
});

describe('saveNewsletter', () => {
  const draft = { name: 'Neu', subTitle: 'Alles Neue', newsletterScope: 'public', admins: [{ key: 'mem', name1: 'Mia', name2: 'Mitglied', modelType: 'person', type: '', subType: '', label: '' }] };

  it('creates an org newsletter owned by the tenant org', async () => {
    const res = await call(saveNewsletter, 'ca', { tenantId: T, newsletter: draft }) as { key: string };
    expect(res.key).toBeTruthy();
    expect(store[`groups/${res.key}`]).toMatchObject({
      name: 'Neu', subTitle: 'Alles Neue', kind: 'newsletter', newsletterScope: 'public',
      parentModelType: 'org', parentKey: T, parentName: 'Lokale Agenda 21', tenants: [T], adminKeys: ['mem'], isArchived: false,
    });
  });

  it('refuses a create by a plain member', async () => {
    const before = snapshot();
    await expect(call(saveNewsletter, 'mem', { tenantId: T, newsletter: draft })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(snapshot()).toBe(before);
  });

  it("refuses scope 'group' on an org newsletter (invariant)", async () => {
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { ...draft, newsletterScope: 'group' } })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { ...draft, okey: 'nl1', newsletterScope: 'group' } })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(store['groups/nl1']['newsletterScope']).toBe('tenant');
  });

  it('refuses an unknown scope', async () => {
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { ...draft, newsletterScope: 'world' } })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('lets a parent-group admin change the group newsletter, keeping kind, tenants and parent', async () => {
    await call(saveNewsletter, 'gadm', { tenantId: T, newsletter: { okey: 'g1-newsletter', name: 'Chor-News', subTitle: 'x', newsletterScope: 'public', admins: [] } });
    expect(store['groups/g1-newsletter']).toMatchObject({
      name: 'Chor-News', newsletterScope: 'public', kind: 'newsletter', parentModelType: 'group', parentKey: 'g1', tenants: [T],
    });
  });

  it('ignores kind, tenants and parent sent by the client', async () => {
    await call(saveNewsletter, 'ca', { tenantId: T, newsletter: { okey: 'nl1', name: 'D', subTitle: '', newsletterScope: 'tenant', admins: [], kind: 'group', tenants: ['t2'], parentKey: 'g1', parentModelType: 'group' } });
    expect(store['groups/nl1']).toMatchObject({ kind: 'newsletter', tenants: [T], parentKey: T, parentModelType: 'org', name: 'D' });
  });

  it('lets an admin of a legacy doc (admins[] only) manage it', async () => {
    await call(saveNewsletter, 'ladm', { tenantId: T, newsletter: { okey: 'legacy', name: 'Alt 2', subTitle: '', newsletterScope: 'tenant', admins: [{ key: 'ladm' }] } });
    expect(store['groups/legacy']).toMatchObject({ name: 'Alt 2', adminKeys: ['ladm'] });
  });

  it('keeps the stored admins and adminKeys when the update omits admins; an explicit list replaces them', async () => {
    await call(saveNewsletter, 'ca', { tenantId: T, newsletter: { okey: 'legacy', name: 'Alt 2', subTitle: '', newsletterScope: 'tenant' } });
    expect(store['groups/legacy']).toMatchObject({ name: 'Alt 2', admins: [{ key: 'ladm' }] });
    expect(store['groups/legacy']['adminKeys']).toBeUndefined();
    await call(saveNewsletter, 'ca', { tenantId: T, newsletter: { okey: 'legacy', name: 'Alt 3', subTitle: '', newsletterScope: 'tenant', admins: [] } });
    expect(store['groups/legacy']).toMatchObject({ name: 'Alt 3', admins: [], adminKeys: [] });
  });

  it('gives a too-long name its own message', async () => {
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { ...draft, name: 'x'.repeat(201) } }))
      .rejects.toMatchObject({ code: 'invalid-argument', message: 'name is too long.' });
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { ...draft, name: '  ' } }))
      .rejects.toMatchObject({ code: 'invalid-argument', message: 'name is required.' });
  });

  it('refuses a plain member updating a newsletter', async () => {
    await expect(call(saveNewsletter, 'mem', { tenantId: T, newsletter: { okey: 'nl1', name: 'X', subTitle: '', newsletterScope: 'tenant', admins: [] } })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('answers not-found for a newsletter of another tenant or a non-newsletter group', async () => {
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { okey: 'other', name: 'X', subTitle: '', newsletterScope: 'tenant', admins: [] } })).rejects.toMatchObject({ code: 'not-found' });
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { okey: 'plain', name: 'X', subTitle: '', newsletterScope: 'tenant', admins: [] } })).rejects.toMatchObject({ code: 'not-found' });
  });

  it('refuses an admin of another tenant', async () => {
    const before = snapshot();
    await expect(call(saveNewsletter, 't2admin', { tenantId: T, newsletter: draft })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(call(saveNewsletter, 't2admin', { tenantId: T, newsletter: { ...draft, okey: 'nl1' } })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(snapshot()).toBe(before);
  });

  it('archives an org newsletter without subscribers, refuses one with subscribers', async () => {
    await call(saveNewsletter, 'ca', { tenantId: T, newsletter: { okey: 'legacy', name: 'Alt', subTitle: '', newsletterScope: 'tenant', admins: [] }, archive: true });
    expect(store['groups/legacy']['isArchived']).toBe(true);
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: { okey: 'nl1', name: 'Dorfnews', subTitle: '', newsletterScope: 'tenant', admins: [] }, archive: true })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(store['groups/nl1']['isArchived']).toBe(false);
  });

  it('refuses when the block is off', async () => {
    state.blockOn = [];
    await expect(call(saveNewsletter, 'ca', { tenantId: T, newsletter: draft })).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});

describe('subscribeNewsletter', () => {
  it("subscribes the caller's own person, idempotently", async () => {
    await expect(call(subscribeNewsletter, 'out', { tenantId: T, newsletterKey: 'nl1' })).resolves.toEqual({ state: 'subscribed' });
    const [sub] = subsOf('out', 'nl1');
    expect(sub).toMatchObject({ personName: 'Otto Aussen', groupName: 'Dorfnews', source: 'app', tenants: [T], dateOfExit: '' });
    expect(sub['confirmedAt']).toMatch(/^\d{14}$/);
    await expect(call(subscribeNewsletter, 'out', { tenantId: T, newsletterKey: 'nl1' })).resolves.toEqual({ state: 'alreadyActive' });
    expect(subsOf('out', 'nl1')).toHaveLength(1);
  });

  it("refuses a non-member on a 'group' newsletter, lets a member subscribe", async () => {
    await expect(call(subscribeNewsletter, 'out', { tenantId: T, newsletterKey: 'g1-newsletter' })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(subsOf('out', 'g1-newsletter')).toHaveLength(0);
    await expect(call(subscribeNewsletter, 'mem', { tenantId: T, newsletterKey: 'g1-newsletter' })).resolves.toEqual({ state: 'subscribed' });
  });

  it('answers not-found for a newsletter of another tenant, an archived one, a plain group', async () => {
    store['groups/legacy']['isArchived'] = true;
    for (const newsletterKey of ['other', 'legacy', 'plain', 'missing']) {
      await expect(call(subscribeNewsletter, 'out', { tenantId: T, newsletterKey })).rejects.toMatchObject({ code: 'not-found' });
    }
  });

  it('refuses a user of another tenant', async () => {
    await expect(call(subscribeNewsletter, 't2admin', { tenantId: T, newsletterKey: 'nl1' })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('refuses when the block is off', async () => {
    state.blockOn = [];
    await expect(call(subscribeNewsletter, 'out', { tenantId: T, newsletterKey: 'nl1' })).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});

describe('addNewsletterSubscriber', () => {
  it('lets a parent-group admin add members, counting the already active ones', async () => {
    store['newsletterSubscriptions/s2'] = { personKey: 'mem', groupKey: 'g1-newsletter', tenants: [T], dateOfEntry: '20261101', dateOfExit: '', isArchived: false };
    await expect(call(addNewsletterSubscriber, 'gadm', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['mem', 'gadm'] })).resolves.toEqual({ added: 1, already: 1 });
    expect(subsOf('gadm', 'g1-newsletter')[0]).toMatchObject({ source: 'app', confirmedAt: '', personName: 'Gabi Admin' });
  });

  it('refuses a parent-group admin (no manager role) adding a non-member, writing nothing', async () => {
    const before = snapshot();
    await expect(call(addNewsletterSubscriber, 'gadm', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['mem', 'out'] })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(snapshot()).toBe(before);
  });

  it('accepts a just-added member whose membership the memberKeys mirror has not caught up with yet', async () => {
    store['memberships/m1'] = { orgKey: 'g1', orgModelType: 'group', memberKey: 'out', memberModelType: 'person', tenants: [T], dateOfExit: '', isArchived: false };
    store['memberships/m2'] = { orgKey: 'g1', orgModelType: 'group', memberKey: 'gone', memberModelType: 'person', tenants: [T], dateOfExit: '20200101', isArchived: false };
    store['persons/gone'] = { firstName: 'Gina', lastName: 'Weg', tenants: [T] };
    await expect(call(addNewsletterSubscriber, 'gadm', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['gone'] })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(call(addNewsletterSubscriber, 'gadm', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['out'] })).resolves.toEqual({ added: 1, already: 0 });
  });

  it('lets a parent-group admin add a group member to a tenant-scope group newsletter, not a non-member', async () => {
    store['groups/g1-newsletter'] = { ...store['groups/g1-newsletter'], newsletterScope: 'tenant' };
    await expect(call(addNewsletterSubscriber, 'gadm', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['out'] })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(call(addNewsletterSubscriber, 'gadm', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['mem'] })).resolves.toEqual({ added: 1, already: 0 });
  });

  it('refuses a plain newsletter admin of an org newsletter (no parent group, no role)', async () => {
    await expect(call(addNewsletterSubscriber, 'ladm', { tenantId: T, newsletterKey: 'legacy', personKeys: ['out'] })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(subsOf('out', 'legacy')).toEqual([]);
  });

  it('lets a memberAdmin add a non-member to a group newsletter', async () => {
    await expect(call(addNewsletterSubscriber, 'ma', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['out'] })).resolves.toEqual({ added: 1, already: 0 });
    expect(subsOf('out', 'g1-newsletter')).toHaveLength(1);
  });

  it('refuses a plain member', async () => {
    await expect(call(addNewsletterSubscriber, 'mem', { tenantId: T, newsletterKey: 'g1-newsletter', personKeys: ['out'] })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(subsOf('out', 'g1-newsletter')).toHaveLength(0);
  });

  it('refuses a person of another tenant, writing nothing', async () => {
    const before = snapshot();
    await expect(call(addNewsletterSubscriber, 'ma', { tenantId: T, newsletterKey: 'nl1', personKeys: ['out', 'foreign'] })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(snapshot()).toBe(before);
  });

  it('answers not-found for a newsletter of another tenant; refuses an admin of another tenant', async () => {
    await expect(call(addNewsletterSubscriber, 'ma', { tenantId: T, newsletterKey: 'other', personKeys: ['out'] })).rejects.toMatchObject({ code: 'not-found' });
    await expect(call(addNewsletterSubscriber, 't2admin', { tenantId: T, newsletterKey: 'nl1', personKeys: ['out'] })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('refuses when the block is off', async () => {
    state.blockOn = [];
    await expect(call(addNewsletterSubscriber, 'ma', { tenantId: T, newsletterKey: 'nl1', personKeys: ['out'] })).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});

describe('listNewsletterIssues', () => {
  it('returns all issues of an active subscriber, newest first, including those before the subscription', async () => {
    await expect(call(listNewsletterIssues, 'mem', { tenantId: T, newsletterKey: 'nl1' })).resolves.toEqual({
      issues: [{ key: 'n2', title: 'Ausgabe 2', date: '20261201120000' }, { key: 'n1', title: 'Ausgabe 1', date: '20260101120000' }],
    });
  });

  it('returns them to a manager who is no subscriber', async () => {
    const res = await call(listNewsletterIssues, 'ca', { tenantId: T, newsletterKey: 'nl1' }) as { issues: unknown[] };
    expect(res.issues).toHaveLength(2);
  });

  it('refuses a non-subscriber non-manager and a former subscriber', async () => {
    await expect(call(listNewsletterIssues, 'out', { tenantId: T, newsletterKey: 'nl1' })).rejects.toMatchObject({ code: 'permission-denied' });
    store['newsletterSubscriptions/s1']['dateOfExit'] = '20261130';
    await expect(call(listNewsletterIssues, 'mem', { tenantId: T, newsletterKey: 'nl1' })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('refuses another tenant', async () => {
    await expect(call(listNewsletterIssues, 'ca', { tenantId: T, newsletterKey: 'other' })).rejects.toMatchObject({ code: 'not-found' });
    await expect(call(listNewsletterIssues, 't2admin', { tenantId: T, newsletterKey: 'nl1' })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('refuses when the block is off', async () => {
    state.blockOn = [];
    await expect(call(listNewsletterIssues, 'mem', { tenantId: T, newsletterKey: 'nl1' })).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});

describe('getNewsletterIssue', () => {
  const ask = (uid: string, noticeKey: string, newsletterKey = 'nl1') => call(getNewsletterIssue, uid, { tenantId: T, newsletterKey, noticeKey });

  it('gives a subscriber an issue sent before they subscribed, without recipients or sender', async () => {
    await expect(ask('mem', 'n1')).resolves.toEqual({ key: 'n1', subject: 'Ausgabe 1', sentAt: '20260101120000', body: '<p>Hallo</p>' });
  });

  it('gives it to a manager who is no subscriber', async () => {
    await expect(ask('ca', 'n2')).resolves.toMatchObject({ key: 'n2', subject: 'Ausgabe 2' });
  });

  it('refuses a former subscriber and a non-subscriber', async () => {
    await expect(ask('out', 'n1')).rejects.toMatchObject({ code: 'permission-denied' });
    store['newsletterSubscriptions/s1']['dateOfExit'] = '20261130';
    await expect(ask('mem', 'n1')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('answers not-found for a notice of another newsletter, a missing or an archived one', async () => {
    await expect(ask('mem', 'n3')).rejects.toMatchObject({ code: 'not-found' });
    await expect(ask('mem', 'nope')).rejects.toMatchObject({ code: 'not-found' });
    store['notices/n2']['isArchived'] = true;
    await expect(ask('mem', 'n2')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('answers not-found for a notice of another tenant', async () => {
    await expect(ask('mem', 'n4')).rejects.toMatchObject({ code: 'not-found' });
    await expect(ask('ca', 'n1', 'other')).rejects.toMatchObject({ code: 'not-found' });
  });
});
