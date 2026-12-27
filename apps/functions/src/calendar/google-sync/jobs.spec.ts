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
import { syncAll as realSyncAll, type PushDeps } from './push';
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
const fullRunAt = (uid: string, at: number) => db.seed(`_calendarSyncState/${uid}_t1`, { lastFullRunAt: at });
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

  it('disconnects a member whose user is linked to another person, or whose person is not in the club', async () => {
    member('relinked', { user: { personKey: 'p-other' } });
    member('elsewhere', { person: { tenants: ['other'] } });
    await runCalendarSyncNightly(NOW, deps);
    expect(synced()).toEqual([]);
    expect(disconnected()).toEqual(['elsewhere_t1', 'relinked_t1']);
  });

  it('disconnects all of them first, outside the 90 s of the sync runs', async () => {
    member('a');
    member('b');
    member('gone1', { user: null });
    member('gone2', { user: null });
    fullRunAt('gone1', 8000);
    fullRunAt('gone2', 9000);
    const log: string[] = [];
    disconnect.mockImplementation(async (id: string) => { clock += 50_000; log.push(id); });
    syncAll.mockImplementation(async (id: string) => { clock += 50_000; log.push(id); });
    await runCalendarSyncNightly(NOW, deps);
    expect(log).toEqual(['gone1_t1', 'gone2_t1', 'a_t1', 'b_t1']);
  });

  it('starts no disconnect after 60 s of them, leaving the rest for the next night, and still syncs', async () => {
    member('a');
    member('gone1', { user: null });
    member('gone2', { user: null });
    member('gone3', { user: null });
    disconnect.mockImplementation(async () => { clock += 40_000; });
    await runCalendarSyncNightly(NOW, deps);
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(synced()).toEqual(['a_t1']);
  });

  it('takes the longest without a full run first, never-run before all, and starts nobody after 90 s', async () => {
    member('newest');
    member('oldest', { sync: { state: 'error' } });
    member('never');
    member('middle');
    fullRunAt('newest', 3000);
    fullRunAt('oldest', 1000);
    fullRunAt('middle', 2000);
    syncAll.mockImplementation(async () => { clock += 40_000; return { written: 0, removed: 0 }; });
    await runCalendarSyncNightly(NOW, deps);
    expect(synced()).toEqual(['never_t1', 'oldest_t1', 'middle_t1']);
  });

  it('does not starve a member whose changes keep syncedAt fresh', async () => {
    member('busy', { sync: { syncedAt: '20270105000000' } });
    member('quiet', { sync: { syncedAt: '20270101000000' } });
    fullRunAt('busy', 1000);
    fullRunAt('quiet', 2000);
    syncAll.mockImplementation(async () => { clock += 90_000; });
    await runCalendarSyncNightly(NOW, deps);
    expect(synced()).toEqual(['busy_t1']);
  });

  it('moves a failing sync to the back, so that the next night reaches the others', async () => {
    member('broken');
    member('fine');
    fullRunAt('fine', 1000);
    // the real run: without a stored token it fails
    const pushDeps = { now: () => 5000, sleep: async () => undefined } as unknown as PushDeps;
    syncAll.mockImplementation(async (id: string, loadEvents) => {
      clock += 90_000;
      await realSyncAll(id, pushDeps, loadEvents);
    });
    await runCalendarSyncNightly(NOW, deps);
    await runCalendarSyncNightly(NOW, deps);
    expect(synced()).toEqual(['broken_t1', 'fine_t1']);
    expect(db.dump('_calendarSyncState/broken_t1')?.['lastFullRunAt']).toBe(5000);
  });

  it('goes on after a member fails, without logging content', async () => {
    member('a', { user: null });
    member('b');
    member('c');
    fullRunAt('b', 1000);
    fullRunAt('c', 2000);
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

  it('runs the syncs marked pending too, under the same eligibility, each once', async () => {
    const mark = (uid: string, tenant = 't1') => db.seed(`_calendarSyncState/${uid}_${tenant}`, { pending: 5 });
    member('busy');
    member('both', { sync: { state: 'error' } });
    member('clear');
    member('revoked', { sync: { state: 'revoked' } });
    member('gone', { user: null });
    for (const uid of ['busy', 'both', 'revoked', 'gone', 'deleted']) mark(uid);
    db.seed('_calendarSyncState/clear_t1', { pending: 0 });
    await runCalendarSyncRetry(NOW, deps);
    expect(synced().sort()).toEqual(['both_t1', 'busy_t1']);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('hands the run the time its events were loaded from', async () => {
    member('a', { sync: { state: 'error' } });
    clock = 700;
    let since: number | undefined;
    syncAll.mockImplementation(async (_id: string, loadEvents: { since?: number }) => { since = loadEvents.since; });
    await runCalendarSyncRetry(NOW, deps);
    expect(since).toBe(700);
  });

  it('goes on after a failure and starts nobody after 60 s', async () => {
    member('a', { sync: { state: 'error' } });
    member('b', { sync: { state: 'error' } });
    member('c', { sync: { state: 'error' } });
    fullRunAt('a', 1);
    fullRunAt('b', 2);
    fullRunAt('c', 3);
    syncAll.mockImplementation(async () => { clock += 30_000; throw new Error('x'); });
    await expect(runCalendarSyncRetry(NOW, deps)).resolves.toBeUndefined();
    expect(synced()).toEqual(['a_t1', 'b_t1']);
  });
});
