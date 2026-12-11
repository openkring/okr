import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ db: undefined as unknown, blockOn: true, blockTenants: undefined as string[] | undefined }));

vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => state.db }));
vi.mock('./access', () => ({ newsletterBlockEnabled: async (_db: unknown, t: string) => (state.blockTenants ? state.blockTenants.includes(t) : state.blockOn) }));

import { fakeDb, Store } from '../credit/testing/credit-fake-db';
import { handleGroupNewsletterSwitch } from './group-newsletter';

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
      admins: [{ key: 'p1', name: 'Anna' }], adminKeys: ['p1'], isArchived: false,
      hasContent: false, hasChat: false, hasCalendar: false, hasTasks: false, hasFiles: false, hasMembers: false, hasNewsletter: false,
    });
  });

  it('restores an archived newsletter without duplicating it', async () => {
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    store['groups/g1-newsletter'] = { name: 'Old', isArchived: true };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']).toMatchObject({ isArchived: false, name: 'Ruderclub' });
  });

  it('restore refreshes admins, adminKeys, tenants, name and parentName but keeps newsletterScope', async () => {
    store['groups/g1'] = { ...GROUP, hasNewsletter: true };
    store['groups/g1-newsletter'] = {
      name: 'Old', parentName: 'Old', admins: [{ key: 'x', name: 'X' }], adminKeys: ['x'], tenants: ['evil'],
      newsletterScope: 'tenant', isArchived: true,
    };
    await handleGroupNewsletterSwitch(event(store, GROUP, store['groups/g1']));
    expect(store['groups/g1-newsletter']).toMatchObject({
      isArchived: false, name: 'Ruderclub', parentName: 'Ruderclub', admins: [{ key: 'p1', name: 'Anna' }],
      adminKeys: ['p1'], tenants: ['scs'], newsletterScope: 'tenant',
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
