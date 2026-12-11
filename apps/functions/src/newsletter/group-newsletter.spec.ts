import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ db: undefined as unknown, blockOn: true, blockTenants: undefined as string[] | undefined }));

vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => state.db }));
vi.mock('./tenant-link', () => ({ releasePersonIfUnlinked: async () => undefined }));
vi.mock('./access', () => ({ newsletterBlockEnabled: async (_db: unknown, t: string) => (state.blockTenants ? state.blockTenants.includes(t) : state.blockOn) }));

import { fakeDb, Store } from '../credit/testing/credit-fake-db';
import { logger } from 'firebase-functions/v2';
import { handleGroupNewsletterMemberExit, handleGroupNewsletterRetire, handleGroupNewsletterSwitch } from './group-newsletter';

type Doc = Record<string, unknown>;

const GROUP: Doc = {
  name: 'Ruderclub', kind: 'group', tenants: ['scs'], hasNewsletter: false,
  admins: [{ key: 'p1', name: 'Anna' }], adminKeys: ['p1'],
};

/** A write event of groups/g1; `store` receives the safety-net write-back. */
function event(store: Store, before: Doc | undefined, after: Doc | undefined, id = 'g1') {
  const path = `groups/${id}`;
  const snap = (d: Doc | undefined) => ({ exists: d !== undefined, data: () => d, ref: { update: async (p: Doc) => { store[path] = { ...store[path], ...p }; } } });
  return { params: { groupId: id }, data: { before: snap(before), after: snap(after) } } as never;
}

describe('handleGroupNewsletterSwitch', () => {
  let store: Store;
  beforeEach(() => {
    store = {};
    state.db = fakeDb(store);
    state.blockOn = true;
    state.blockTenants = undefined;
  });

  it('creates the newsletter when hasNewsletter goes false to true', async () => {
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    const nl = store['groups/g1-newsletter'];
    expect(nl).toMatchObject({
      okey: 'g1-newsletter', name: 'Ruderclub', kind: 'newsletter', newsletterScope: 'group',
      parentKey: 'g1', parentName: 'Ruderclub', parentModelType: 'group', tenants: ['scs'],
      // the group's admins are not copied: they manage the newsletter through the live parent group
      admins: [], adminKeys: [], isArchived: false,
      hasContent: false, hasChat: false, hasCalendar: false, hasTasks: false, hasFiles: false, hasMembers: false, hasNewsletter: false,
    });
  });

  it('restores an archived newsletter without duplicating it', async () => {
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    store['groups/g1-newsletter'] = { name: 'Old', isArchived: true };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']).toMatchObject({ isArchived: false, name: 'Ruderclub' });
  });

  it('restore clears admins and adminKeys, refreshes tenants, name and parentName but keeps newsletterScope', async () => {
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    store['groups/g1-newsletter'] = {
      name: 'Old', parentName: 'Old', admins: [{ key: 'x', name: 'X' }], adminKeys: ['x'], tenants: ['evil'],
      newsletterScope: 'tenant', isArchived: true,
    };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']).toMatchObject({
      isArchived: false, name: 'Ruderclub', parentName: 'Ruderclub', admins: [],
      adminKeys: [], tenants: ['scs'], newsletterScope: 'tenant',
    });
  });

  it('only the group tenants with the newsletter block become newsletter tenants', async () => {
    state.blockTenants = ['scs'];
    store['groups/g1'] = { ...GROUP, tenants: ['scs', 'other'], hasNewsletter: true };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']['tenants']).toEqual(['scs']);
  });

  it('restore also limits tenants to those with the block', async () => {
    state.blockTenants = ['scs'];
    store['groups/g1'] = { ...GROUP, tenants: ['scs', 'other'], hasNewsletter: true };
    store['groups/g1-newsletter'] = { tenants: ['scs', 'other', 'evil'], isArchived: true };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']['tenants']).toEqual(['scs']);
  });

  it('leaves an active newsletter untouched', async () => {
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    store['groups/g1-newsletter'] = { name: 'Custom', isArchived: false };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']).toEqual({ name: 'Custom', isArchived: false });
  });

  it('does nothing when the newsletter block is off', async () => {
    state.blockOn = false;
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']).toBeUndefined();
  });

  it('writes hasNewsletter back to true when switched off with active subscribers', async () => {
    const off = { ...GROUP, hasNewsletter: false };
    store['groups/g1'] = off;
    store['groups/g1-newsletter'] = { isArchived: false };
    store['newsletterSubscriptions/s1'] = { tenants: ['scs'], groupKey: 'g1-newsletter', personKey: 'p2' };
    await handleGroupNewsletterSwitch(event(store, { ...GROUP, hasNewsletter: true }, off));
    expect(store['groups/g1']['hasNewsletter']).toBe(true);
    expect(store['groups/g1-newsletter']['isArchived']).toBe(false);
  });

  it('ignores an exited or archived subscription when switching off', async () => {
    const off = { ...GROUP, hasNewsletter: false };
    store['groups/g1'] = off;
    store['groups/g1-newsletter'] = { isArchived: false };
    store['newsletterSubscriptions/s1'] = { tenants: ['scs'], groupKey: 'g1-newsletter', personKey: 'p2', dateOfExit: '20260101' };
    await handleGroupNewsletterSwitch(event(store, { ...GROUP, hasNewsletter: true }, off));
    expect(store['groups/g1']['hasNewsletter']).toBe(false);
    expect(store['groups/g1-newsletter']['isArchived']).toBe(true);
  });

  it('archives the newsletter when switched off without subscribers', async () => {
    const off = { ...GROUP, hasNewsletter: false };
    store['groups/g1'] = off;
    store['groups/g1-newsletter'] = { isArchived: false };
    await handleGroupNewsletterSwitch(event(store, { ...GROUP, hasNewsletter: true }, off));
    expect(store['groups/g1-newsletter']['isArchived']).toBe(true);
  });

  it('the write-back run (false to true, newsletter active) changes nothing', async () => {
    const on = { ...GROUP, hasNewsletter: true };
    store['groups/g1'] = on;
    store['groups/g1-newsletter'] = { name: 'Keep', isArchived: false };
    const snapshot = JSON.stringify(store);
    await handleGroupNewsletterSwitch(event(store, { ...GROUP, hasNewsletter: false }, on));
    expect(JSON.stringify(store)).toBe(snapshot);
  });

  it('ignores unchanged hasNewsletter, deletions and non-group documents', async () => {
    const on = { ...GROUP, hasNewsletter: true };
    await handleGroupNewsletterSwitch(event(store, on, { ...on, name: 'X' }));
    await handleGroupNewsletterSwitch(event(store, on, undefined));
    await handleGroupNewsletterSwitch(event(store, { ...GROUP }, { ...on, kind: 'newsletter' }));
    await handleGroupNewsletterSwitch(event(store, { ...GROUP }, { ...on, kind: 'pinboard' }));
    expect(Object.keys(store)).toEqual([]);
  });

  it('treats a document without kind as an ordinary group', async () => {
    const { kind: _k, ...legacy } = GROUP;
    void _k;
    store['groups/g1'] = { ...legacy, hasNewsletter: true };
    await handleGroupNewsletterSwitch(event(store, legacy, store['groups/g1']));
    expect(store['groups/g1-newsletter']).toBeDefined();
  });

  it('two concurrent switch-ons make one document', async () => {
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    const e = () => event(store, GROUP, store['groups/g1']);
    await Promise.all([handleGroupNewsletterSwitch(e()), handleGroupNewsletterSwitch(e())]);
    expect(Object.keys(store).filter((p) => p.endsWith('-newsletter'))).toEqual(['groups/g1-newsletter']);
  });
});

describe('handleGroupNewsletterMemberExit', () => {
  let store: Store;
  const G = { name: 'Ruderclub', kind: 'group', tenants: ['scs'], memberKeys: ['a', 'b'] };
  beforeEach(() => {
    store = {};
    state.db = fakeDb(store);
    store['groups/g1'] = G;
    store['newsletterSubscriptions/sa'] = { tenants: ['scs'], groupKey: 'g1-newsletter', personKey: 'a' };
    store['newsletterSubscriptions/sb'] = { tenants: ['scs'], groupKey: 'g1-newsletter', personKey: 'b' };
  });
  const exit = (before: Doc | undefined, after: Doc | undefined) => handleGroupNewsletterMemberExit(event(store, before, after));

  it('ends the subscription of a removed member of a group-scope newsletter', async () => {
    store['groups/g1-newsletter'] = { newsletterScope: 'group', tenants: ['scs'], isArchived: false };
    await exit(G, { ...G, memberKeys: ['a'] });
    expect(store['newsletterSubscriptions/sb']['dateOfExit']).toMatch(/^\d{8}$/);
    expect(store['newsletterSubscriptions/sa']['dateOfExit']).toBeUndefined();
  });

  it('leaves a tenant-scope newsletter untouched', async () => {
    store['groups/g1-newsletter'] = { newsletterScope: 'tenant', tenants: ['scs'], isArchived: false };
    await exit(G, { ...G, memberKeys: ['a'] });
    expect(store['newsletterSubscriptions/sb']['dateOfExit']).toBeUndefined();
  });

  it('treats a newsletter without scope as tenant scope', async () => {
    store['groups/g1-newsletter'] = { tenants: ['scs'], isArchived: false };
    await exit(G, { ...G, memberKeys: ['a'] });
    expect(store['newsletterSubscriptions/sb']['dateOfExit']).toBeUndefined();
  });

  it('does nothing without a newsletter, and for an archived one', async () => {
    await exit(G, { ...G, memberKeys: ['a'] });
    store['groups/g1-newsletter'] = { newsletterScope: 'group', tenants: ['scs'], isArchived: true };
    await exit(G, { ...G, memberKeys: ['a'] });
    expect(store['newsletterSubscriptions/sb']['dateOfExit']).toBeUndefined();
  });

  it('a member added ends nothing and reads no newsletter', async () => {
    store['groups/g1-newsletter'] = { newsletterScope: 'group', tenants: ['scs'], isArchived: false };
    await exit(G, { ...G, memberKeys: ['a', 'b', 'c'] });
    expect(store['newsletterSubscriptions/sb']['dateOfExit']).toBeUndefined();
  });

  it('ignores creation, deletion, and non-group documents', async () => {
    store['groups/g1-newsletter'] = { newsletterScope: 'group', tenants: ['scs'], isArchived: false };
    await exit(undefined, { ...G, memberKeys: ['a'] });
    await exit(G, undefined);
    await exit({ ...G, kind: 'chat' }, { ...G, kind: 'chat', memberKeys: ['a'] });
    expect(store['newsletterSubscriptions/sb']['dateOfExit']).toBeUndefined();
  });

  it('does not throw for a removed member without subscription or with an ended one', async () => {
    store['groups/g1-newsletter'] = { newsletterScope: 'group', tenants: ['scs'], isArchived: false };
    store['newsletterSubscriptions/sb']['dateOfExit'] = '20260101';
    await expect(exit({ ...G, memberKeys: ['a', 'b', 'z'] }, { ...G, memberKeys: ['a'] })).resolves.toBeUndefined();
    expect(store['newsletterSubscriptions/sb']['dateOfExit']).toBe('20260101');
  });
});

describe('handleGroupNewsletterRetire', () => {
  let store: Store;
  const G: Doc = { ...GROUP, hasNewsletter: true };
  const NL: Doc = { name: 'Ruderclub', kind: 'newsletter', newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1', tenants: ['scs'], isArchived: false };
  const SUB: Doc = { personKey: 'a', groupKey: 'g1-newsletter', tenants: ['scs'], dateOfEntry: '20260101', dateOfExit: '', isArchived: false };
  beforeEach(() => {
    store = { 'groups/g1-newsletter': { ...NL } };
    state.db = fakeDb(store);
    vi.mocked(logger.warn).mockClear();
  });
  const retire = (before: Doc | undefined, after: Doc | undefined) => handleGroupNewsletterRetire(event(store, before, after));

  it('archiving the group archives its subscriber-free newsletter', async () => {
    await retire(G, { ...G, isArchived: true });
    expect(store['groups/g1-newsletter']['isArchived']).toBe(true);
  });

  it('archiving the group keeps a newsletter with active subscribers, with a warning', async () => {
    store['newsletterSubscriptions/s1'] = { ...SUB };
    await retire(G, { ...G, isArchived: true });
    expect(store['groups/g1-newsletter']['isArchived']).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('a hard-deleted group archives its subscriber-free newsletter', async () => {
    await retire(G, undefined);
    expect(store['groups/g1-newsletter']['isArchived']).toBe(true);
  });

  it('a hard-deleted group keeps a newsletter with active subscribers, with a warning', async () => {
    store['newsletterSubscriptions/s1'] = { ...SUB };
    await retire(G, undefined);
    expect(store['groups/g1-newsletter']['isArchived']).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('an ended subscription does not keep the newsletter', async () => {
    store['newsletterSubscriptions/s1'] = { ...SUB, dateOfExit: '20260201' };
    await retire(G, { ...G, isArchived: true });
    expect(store['groups/g1-newsletter']['isArchived']).toBe(true);
  });

  it("losing the newsletter's only tenant archives it", async () => {
    await retire({ ...G, tenants: ['scs', 'kring'] }, { ...G, tenants: ['kring'] });
    expect(store['groups/g1-newsletter']['isArchived']).toBe(true);
  });

  it('losing one of two newsletter tenants detaches that tenant only', async () => {
    store['groups/g1-newsletter'] = { ...NL, tenants: ['scs', 'kring'] };
    await retire({ ...G, tenants: ['scs', 'kring'] }, { ...G, tenants: ['scs'] });
    expect(store['groups/g1-newsletter']).toMatchObject({ isArchived: false, tenants: ['scs'] });
  });

  it('ignores ordinary updates, a group without newsletter, an archived newsletter and non-group documents', async () => {
    const before = JSON.stringify(store);
    await retire(G, { ...G, name: 'Neu' });
    await retire({ ...G, hasNewsletter: false }, undefined);
    await retire({ ...G, kind: 'newsletter' }, undefined);
    await retire(undefined, G);
    expect(JSON.stringify(store)).toBe(before);
    store['groups/g1-newsletter'] = { ...NL, isArchived: true };
    await expect(retire(G, undefined)).resolves.toBeUndefined();
  });
});
