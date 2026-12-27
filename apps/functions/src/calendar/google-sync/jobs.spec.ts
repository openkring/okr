import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger }));

import { runCalendarSyncNightly, runCalendarSyncRetry, type JobDeps } from './jobs';
import type { SyncContext } from './select.logic';

const NOW = new Date('2027-01-05T02:15:00Z');

let db: FakeFirestore;
let clock: number;
let deps: JobDeps;
let syncAll: ReturnType<typeof vi.fn>;
let disconnect: ReturnType<typeof vi.fn>;

/** A member with everything in order. */
function member(uid: string, patch: { sync?: object; user?: object | null; person?: object | null; tenant?: string } = {}) {
  const tenant = patch.tenant ?? 't1';
  db.seed(`calendar-syncs/${uid}_${tenant}`, { tenants: [tenant], personKey: `p-${uid}`, accountEmail: `${uid}@example.com`, state: 'active', syncedAt: '', error: '', ...patch.sync });
  if (patch.user !== null) db.seed(`users/${uid}`, { tenants: [tenant], personKey: `p-${uid}`, ...patch.user });
  if (patch.person !== null) db.seed(`persons/p-${uid}`, { tenants: [tenant], ...patch.person });
}
const synced = () => syncAll.mock.calls.map(c => c[0]);
const disconnected = () => disconnect.mock.calls.map(c => c[0]).sort();

beforeEach(() => {
  vi.clearAllMocks();
  db = new FakeFirestore();
  dbRef.current = db;
  clock = 0;
  db.seed('app-config/t1', { enabledFeatures: ['calendarsync'] });
  db.seed('app-config/off', { enabledFeatures: ['calevent'] });
  syncAll = vi.fn(async () => ({ written: 0, removed: 0 }));
  disconnect = vi.fn(async () => undefined);
  deps = { nowMs: () => clock, syncAll, disconnectSync: disconnect };
});

describe('nightly', () => {
  it('disconnects a member who is archived, gone, has left, or whose club switched the block off', async () => {
    member('ok');
    member('userArchived', { user: { isArchived: true } });
    member('userGone', { user: null });
    member('personArchived', { person: { isArchived: true } });
    member('personGone', { person: null });
    member('left', { user: { tenants: ['other'] } });
    member('blockOff', { tenant: 'off' });
    member('revokedGone', { sync: { state: 'revoked' }, user: null });
    await runCalendarSyncNightly(NOW, deps);
    expect(synced()).toEqual(['ok_t1']);
    expect(disconnected()).toEqual(['blockOff_off', 'left_t1', 'personArchived_t1', 'personGone_t1', 'revokedGone_t1', 'userArchived_t1', 'userGone_t1']);
    expect(disconnect).toHaveBeenCalledWith('userGone_t1', 'userGone@example.com');
  });

  it('takes the longest unsynced first, errors included, and starts nobody after 90 s', async () => {
    member('newest', { sync: { syncedAt: '20270104030000' } });
    member('oldest', { sync: { syncedAt: '20270101030000', state: 'error' } });
    member('never');
    member('middle', { sync: { syncedAt: '20270103030000' } });
    syncAll.mockImplementation(async () => { clock += 40_000; return { written: 0, removed: 0 }; });
    await runCalendarSyncNightly(NOW, deps);
    expect(synced()).toEqual(['never_t1', 'oldest_t1', 'middle_t1']);
  });

  it('goes on after a member fails, without logging content', async () => {
    member('a', { user: null });
    member('b');
    member('c', { sync: { syncedAt: '20270104030000' } });
    disconnect.mockRejectedValue(new Error('secret content'));
    syncAll.mockRejectedValueOnce(new Error('secret content'));
    await expect(runCalendarSyncNightly(NOW, deps)).resolves.toBeUndefined();
    expect(synced()).toEqual(['b_t1', 'c_t1']);
    expect(JSON.stringify([logger.warn.mock.calls, logger.error.mock.calls])).not.toContain('secret content');
  });

  it('loads the events of a tenant once for all its members', async () => {
    member('a');
    member('b');
    db.seed('calevents/e1', { tenants: ['t1'], isArchived: false, startDate: '20270110', calendars: ['c1'] });
    const ctx: SyncContext = { tenantId: 't1', personKey: 'p-a', allowedCalendarKeys: ['c1'], invitedEventKeys: [], from: '20261001', to: '20280101' };
    const loaded: number[] = [];
    syncAll.mockImplementation(async (_id: string, loadEvents: (c: SyncContext) => Promise<unknown[]>) => {
      loaded.push((await loadEvents(ctx)).length);
      return { written: 0, removed: 0 };
    });
    const collection = vi.spyOn(db, 'collection');
    await runCalendarSyncNightly(NOW, deps);
    expect(loaded).toEqual([1, 1]);
    expect(collection.mock.calls.filter(c => c[0] === 'calevents')).toHaveLength(1);
  });
});

describe('retry', () => {
  it('runs the errored syncs of members who may still sync, and disconnects nobody', async () => {
    member('ok', { sync: { state: 'error' } });
    member('active');
    member('revoked', { sync: { state: 'revoked' } });
    member('gone', { sync: { state: 'error' }, user: null });
    member('blockOff', { sync: { state: 'error' }, tenant: 'off' });
    await runCalendarSyncRetry(NOW, deps);
    expect(synced()).toEqual(['ok_t1']);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('goes on after a failure and starts nobody after 60 s', async () => {
    member('a', { sync: { state: 'error', syncedAt: '1' } });
    member('b', { sync: { state: 'error', syncedAt: '2' } });
    member('c', { sync: { state: 'error', syncedAt: '3' } });
    syncAll.mockImplementation(async () => { clock += 30_000; throw new Error('x'); });
    await expect(runCalendarSyncRetry(NOW, deps)).resolves.toBeUndefined();
    expect(synced()).toEqual(['a_t1', 'b_t1']);
  });
});
