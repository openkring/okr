import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

import { TokenRevokedError } from '../../external-doc/gdrive-client';
import { sealToken } from '../../external-doc/token-crypto';
import { GcalError } from './gcal-client';
import { googleEventId, type GcalEvent } from './map.logic';
import { PushDeps, realPushDeps, syncAll, syncEvent } from './push';
import { SyncBusyError, deleteState, withSyncLock } from './store';

const KEY = Buffer.alloc(32, 7).toString('base64');
const SYNC = 'u1_t1';
const STATE = `_calendarSyncState/${SYNC}`;
const calevent = (patch: object = {}) => ({
  tenants: ['t1'], isArchived: false, startDate: '20270110', startTime: '18:00', durationMinutes: 60, calendars: ['c1'], name: 'Training', ...patch,
});

let db: FakeFirestore;
/** The fake Google account: calendars by id, events by id. */
let google: Map<string, Map<string, GcalEvent>>;
let calls: { op: string; calendarId: string; eventId: string; at: number; ev?: GcalEvent }[];
let clock: number;
let deps: PushDeps;
let notify: ReturnType<typeof vi.fn>;
let created: string[];

const record = (op: string, calendarId: string, eventId: string, ev?: GcalEvent) => calls.push({ op, calendarId, eventId, at: clock, ev });
const ops = () => calls.map(c => c.op);
const clear = () => { calls.length = 0; };
const stored = (key: string) => db.dump(`${STATE}/events/${key}`);
const syncDoc = () => db.dump(`calendar-syncs/${SYNC}`);

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  google = new Map();
  calls = [];
  created = [];
  clock = Date.UTC(2027, 0, 5, 12);
  notify = vi.fn().mockResolvedValue({ pushed: 1, mailed: 0 });
  deps = {
    now: () => clock,
    // yields a macrotask, so a run waiting for the lease does not starve the one holding it
    sleep: async ms => { await new Promise(resolve => setImmediate(resolve)); clock += ms; },
    secrets: () => ({ clientId: 'id', clientSecret: 'secret', tokenKey: KEY }),
    google: {
      refreshAccess: vi.fn(async () => 'access'),
      createCalendar: vi.fn(async (_t: string, title: string) => {
        const id = `cal${created.push(title)}`;
        google.set(id, new Map());
        record('create', id, '');
        return id;
      }),
      insertEvent: vi.fn(async (_t: string, calendarId: string, ev: GcalEvent) => {
        record('insert', calendarId, ev.id, ev);
        const cal = google.get(calendarId);
        if (!cal) return 'noCalendar' as const;
        if (cal.has(ev.id)) return 'exists' as const;
        cal.set(ev.id, ev);
        return 'ok' as const;
      }),
      getCalendar: vi.fn(async (_t: string, calendarId: string) => google.has(calendarId)),
      patchEvent: vi.fn(async (_t: string, calendarId: string, ev: GcalEvent) => {
        record('patch', calendarId, ev.id, ev);
        const cal = google.get(calendarId);
        if (!cal?.has(ev.id)) return 'gone' as const;
        cal.set(ev.id, ev);
        return 'ok' as const;
      }),
      deleteEvent: vi.fn(async (_t: string, calendarId: string, eventId: string) => {
        record('delete', calendarId, eventId);
        google.get(calendarId)?.delete(eventId);
      }),
    },
    appUrl: async () => 'https://app.example.test',
    notify,
  };

  db.seed('app-config/t1', { appName: 'Ruderclub' });
  db.seed(`calendar-syncs/${SYNC}`, { tenants: ['t1'], personKey: 'p1', state: 'active', error: '', syncedAt: '' });
  db.seed(`provider-tokens/calsync_${SYNC}`, { sealed: sealToken('refresh', KEY, `calsync_${SYNC}`) });
  db.seed('memberships/m1', { memberKey: 'p1', memberModelType: 'person', isArchived: false, tenants: ['t1'], orgModelType: 'org', orgKey: 'o1' });
  db.seed('calendars/c1', { owner: 'org.o1', isArchived: false, tenants: ['t1'] });
  db.seed('calevents/e1', calevent());
  db.seed('calevents/e2', calevent({ startDate: '20270111' }));
});

describe('syncAll', () => {
  it('creates the calendar, inserts every view event and records the success', async () => {
    db.seed('comments/k1', { parentKey: 'calevent.e1', tenants: ['t1'], isArchived: false, description: 'own', creationDateTime: '2027' });
    db.seed('comments/k2', { parentKey: 'calevent.e1', tenants: ['t2'], isArchived: false, description: 'foreign', creationDateTime: '2027' });

    expect(await syncAll(SYNC, deps)).toEqual({ written: 2, removed: 0 });

    expect(created).toEqual(['Kring – Ruderclub']);
    expect(db.dump(STATE)).toMatchObject({ calendarId: 'cal1', lockedUntil: 0 });
    const e1 = google.get('cal1')?.get(googleEventId('e1'));
    expect(e1?.description).toContain('own');
    expect(e1?.description).not.toContain('foreign');
    expect(e1?.description).toContain('https://app.example.test');
    expect(stored('e1')?.['hash']).toEqual(expect.any(String));
    expect(syncDoc()).toMatchObject({ state: 'active', error: '', syncedAt: '20270105130000' });
  });

  it('names the calendar after the tenant without an appName', async () => {
    db.seed('app-config/t1', {});
    await syncAll(SYNC, deps);
    expect(created).toEqual(['Kring – t1']);
  });

  it('makes no write call the second time', async () => {
    await syncAll(SYNC, deps);
    clear();
    expect(await syncAll(SYNC, deps)).toEqual({ written: 0, removed: 0 });
    expect(ops()).toEqual([]);
    expect(deps.google.getCalendar).toHaveBeenCalledTimes(1);
  });

  it('recreates and refills a calendar deleted in Google although nothing changed', async () => {
    await syncAll(SYNC, deps);
    google.delete('cal1');
    expect(await syncAll(SYNC, deps)).toEqual({ written: 2, removed: 0 });
    expect(db.dump(STATE)).toMatchObject({ calendarId: 'cal2' });
    expect(google.get('cal2')?.size).toBe(2);
  });

  it('patches a changed event once', async () => {
    await syncAll(SYNC, deps);
    clear();
    db.seed('calevents/e1', calevent({ name: 'Regatta' }));
    expect(await syncAll(SYNC, deps)).toEqual({ written: 1, removed: 0 });
    expect(ops()).toEqual(['patch']);
  });

  it.each([
    ['left the view', () => db.seed('calevents/e1', calevent({ calendars: ['other'] }))],
    ['was archived', () => db.seed('calevents/e1', calevent({ isArchived: true }))],
    ['was deleted', () => db.remove('calevents/e1')],
  ])('deletes an event that %s', async (_label, change) => {
    await syncAll(SYNC, deps);
    clear();
    change();
    expect(await syncAll(SYNC, deps)).toEqual({ written: 0, removed: 1 });
    expect(calls.map(c => [c.op, c.eventId])).toEqual([['delete', googleEventId('e1')]]);
    expect(stored('e1')).toBeUndefined();
    expect(stored('e2')).toBeDefined();
  });

  it('patches with status confirmed when the id is taken', async () => {
    await syncAll(SYNC, deps);
    db.remove(`${STATE}/events/e1`);
    clear();
    expect(await syncAll(SYNC, deps)).toEqual({ written: 1, removed: 0 });
    expect(ops()).toEqual(['insert', 'patch']);
    expect(calls[1].ev?.status).toBe('confirmed');
    expect(stored('e1')).toBeDefined();
  });

  it.each([
    ['insert answers noCalendar', ['e3']],
    ['patch answers gone and insert noCalendar', ['e2']],
  ])('recreates the calendar when %s, writing every event once', async (_label, [changed]) => {
    await syncAll(SYNC, deps);
    google.delete('cal1');
    db.seed(`calevents/${changed}`, calevent({ startDate: '20270112', name: 'New' }));
    db.seed(`${STATE}/events/stale`, { hash: 'x' });
    clear();

    const total = changed === 'e3' ? 3 : 2;
    expect(await syncAll(SYNC, deps)).toEqual({ written: total, removed: 0 });

    expect(created).toHaveLength(2);
    expect(db.dump(STATE)).toMatchObject({ calendarId: 'cal2' });
    const inNew = calls.filter(c => c.op === 'insert' && c.calendarId === 'cal2').map(c => c.eventId);
    expect(inNew).toHaveLength(total);
    expect(new Set(inNew).size).toBe(total);
    expect(db.ids(`${STATE}/events`)).not.toContain('stale');
    expect(db.ids(`${STATE}/events`)).toHaveLength(total);
  });

  it('throws on a second noCalendar in the same run', async () => {
    deps.google.insertEvent = vi.fn(async () => 'noCalendar' as const);
    await expect(syncAll(SYNC, deps)).rejects.toThrow();
    expect(created).toHaveLength(2);
    expect(syncDoc()).toMatchObject({ state: 'error', error: '@calendar/calevent.sync.error.failed' });
  });

  it('gives up the connection when the token is revoked, notifying once', async () => {
    await syncAll(SYNC, deps);
    deps.google.refreshAccess = vi.fn(async () => { throw new TokenRevokedError(); });
    clear();

    await syncAll(SYNC, deps);
    await syncAll(SYNC, deps);

    expect(syncDoc()?.['state']).toBe('revoked');
    expect(db.dump(`provider-tokens/calsync_${SYNC}`)).toBeUndefined();
    expect(db.dump(STATE)).toBeUndefined();
    expect(db.ids(`${STATE}/events`)).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatchObject({ personKeys: ['p1'], tenantId: 't1', push: { source: 'event' } });
    expect(ops()).toEqual([]);
  });

  it('records another failure, keeps the hashes written so far and resumes', async () => {
    const insert = deps.google.insertEvent;
    let n = 0;
    deps.google.insertEvent = vi.fn(async (...args: Parameters<typeof insert>) => {
      if (++n === 2) throw new Error('google event insert failed: 500');
      return insert(...args);
    });
    await expect(syncAll(SYNC, deps)).rejects.toThrow('500');
    expect(syncDoc()).toMatchObject({ state: 'error', error: '@calendar/calevent.sync.error.failed', syncedAt: '' });
    expect(db.ids(`${STATE}/events`)).toEqual(['e1']);

    expect(await syncAll(SYNC, deps)).toEqual({ written: 1, removed: 0 });
    expect(syncDoc()).toMatchObject({ state: 'active', error: '' });
  });

  it.each([
    ['missing', () => db.remove(`calendar-syncs/${SYNC}`)],
    ['revoked', () => db.seed(`calendar-syncs/${SYNC}`, { tenants: ['t1'], personKey: 'p1', state: 'revoked' })],
  ])('does nothing when the sync doc is %s', async (_label, arrange) => {
    arrange();
    expect(await syncAll(SYNC, deps)).toEqual({ written: 0, removed: 0 });
    await syncEvent(SYNC, 'e1', deps);
    expect(deps.google.refreshAccess).not.toHaveBeenCalled();
    expect(ops()).toEqual([]);
  });

  it('spaces writes at least 120 ms apart', async () => {
    db.seed('calevents/e3', calevent());
    await syncAll(SYNC, deps);
    const gaps = calls.slice(1).map((c, i) => c.at - calls[i].at);
    expect(gaps).toHaveLength(3);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(120);
  });
});

describe('a rejected event', () => {
  const rejecting = (keys: string[], status: number) => {
    const bad = keys.map(googleEventId);
    for (const op of ['insertEvent', 'patchEvent'] as const) {
      const real = deps.google[op] as (t: string, c: string, ev: GcalEvent) => Promise<never>;
      deps.google[op] = vi.fn(async (t: string, c: string, ev: GcalEvent) => {
        if (bad.includes(ev.id)) throw new GcalError(`google event ${op} failed: ${status} x`, status);
        return real(t, c, ev);
      });
    }
  };

  beforeEach(async () => {
    db.seed('calevents/e3', calevent());
    await syncAll(SYNC, deps);
    clear();
    db.remove('calevents/e3');
    db.seed('calevents/e1', calevent({ name: 'A' }));
    db.seed('calevents/e2', calevent({ name: 'B' }));
    db.seed('calevents/e4', calevent({ name: 'D' }));
  });

  it('does not stop the removals or the other events, and leaves the sync in error', async () => {
    rejecting(['e2'], 400);
    await expect(syncAll(SYNC, deps)).rejects.toThrow('400');
    expect(calls.map(c => [c.op, c.eventId])).toEqual([
      ['delete', googleEventId('e3')], ['patch', googleEventId('e1')], ['insert', googleEventId('e4')],
    ]);
    expect(db.ids(`${STATE}/events`)).toEqual(['e1', 'e2', 'e4']);
    expect(syncDoc()).toMatchObject({ state: 'error', error: '@calendar/calevent.sync.error.failed' });
  });

  it.each([401, 403, 429, 500])('aborts on %i, the removals already done', async status => {
    rejecting(['e1'], status);
    await expect(syncAll(SYNC, deps)).rejects.toThrow(String(status));
    expect(calls.map(c => [c.op, c.eventId])).toEqual([['delete', googleEventId('e3')]]);
    expect(syncDoc()).toMatchObject({ state: 'error' });
  });
});

describe('the pending marker', () => {
  const pending = () => db.dump(STATE)?.['pending'];
  const mark = (at: number) => db.seed(STATE, { ...db.dump(STATE), pending: at });

  beforeEach(async () => {
    await syncAll(SYNC, deps);
  });

  it('is cleared by a full run that loaded its events after it', async () => {
    mark(clock - 1);
    await syncAll(SYNC, deps);
    expect(pending()).toBe(0);
  });

  it('stays when it was set while the run was under way', async () => {
    db.seed('calevents/e1', calevent({ name: 'A' }));
    deps.google.patchEvent = vi.fn(async () => {
      clock += 1000;
      mark(clock);
      return 'ok' as const;
    });
    await syncAll(SYNC, deps);
    expect(pending()).toBe(clock);
  });

  it('stays when the shared events were loaded before it', async () => {
    const at = clock - 10;
    mark(at);
    await syncAll(SYNC, deps, Object.assign(async () => [], { since: at - 10 }));
    expect(pending()).toBe(at);
  });

  it('stays when the run fails', async () => {
    mark(clock - 1);
    db.seed('calevents/e1', calevent({ name: 'A' }));
    deps.google.patchEvent = vi.fn(async () => { throw new Error('x'); });
    await expect(syncAll(SYNC, deps)).rejects.toThrow();
    expect(pending()).toBeLessThan(clock);
    expect(pending()).toBeGreaterThan(0);
  });

  it('survives forgetting the state under a held lease', async () => {
    await withSyncLock(SYNC, async () => {
      mark(5);
      await deleteState(SYNC);
      expect(pending()).toBe(5);
    }, deps);
  });
});

describe('the real app url', () => {
  it('fails when it cannot be looked up, so that no hash changes', async () => {
    await expect(realPushDeps.appUrl('nobody')).rejects.toThrow();
  });
});

describe('syncEvent', () => {
  beforeEach(async () => {
    await syncAll(SYNC, deps);
    clear();
  });

  it('writes the current event read by key', async () => {
    db.seed('calevents/e1', calevent({ name: 'Latest' }));
    await syncEvent(SYNC, 'e1', deps);
    expect(calls.map(c => [c.op, c.ev?.summary])).toEqual([['patch', 'Latest']]);
  });

  it('makes no call for an unchanged event', async () => {
    await syncEvent(SYNC, 'e1', deps);
    expect(ops()).toEqual([]);
    expect(deps.google.refreshAccess).toHaveBeenCalledTimes(1); // the initial syncAll only
  });

  it('removes a deleted event', async () => {
    db.remove('calevents/e1');
    await syncEvent(SYNC, 'e1', deps);
    expect(ops()).toEqual(['delete']);
    expect(stored('e1')).toBeUndefined();
  });

  it('rewrites everything into a new calendar when the old one is gone', async () => {
    google.delete('cal1');
    db.seed('calevents/e1', calevent({ name: 'Latest' }));
    await syncEvent(SYNC, 'e1', deps);
    expect(db.dump(STATE)).toMatchObject({ calendarId: 'cal2' });
    expect(google.get('cal2')?.size).toBe(2);
  });

  it('leaves an earlier error for the next full run to clear', async () => {
    db.seed(`calendar-syncs/${SYNC}`, { tenants: ['t1'], personKey: 'p1', state: 'error', error: 'k', syncedAt: '' });
    db.seed('calevents/e1', calevent({ name: 'Latest' }));
    await syncEvent(SYNC, 'e1', deps);
    expect(syncDoc()).toMatchObject({ state: 'error', error: 'k' });
  });

  it('does nothing before the calendar exists', async () => {
    db.remove(STATE);
    db.seed('calevents/e1', calevent({ name: 'Latest' }));
    await syncEvent(SYNC, 'e1', deps);
    expect(ops()).toEqual([]);
    expect(created).toHaveLength(1);
  });
});

describe('the per-sync lease', () => {
  beforeEach(async () => {
    await syncAll(SYNC, deps);
    clear();
  });

  it('lets concurrent runs recreate the calendar once, losing no event', async () => {
    google.delete('cal1');
    db.seed('calevents/e1', calevent({ name: 'A' }));
    db.seed('calevents/e2', calevent({ name: 'B' }));
    await Promise.all([syncEvent(SYNC, 'e1', deps), syncEvent(SYNC, 'e2', deps)]);
    expect(created).toHaveLength(2);
    expect([...(google.get('cal2')?.values() ?? [])].map(e => e.summary).sort()).toEqual(['A', 'B']);
    expect(db.ids(`${STATE}/events`)).toEqual(['e1', 'e2']);
  });

  it('gives up on a busy lease without recording an error', async () => {
    db.seed(STATE, { calendarId: 'cal1', lockedUntil: clock + 3_600_000, lockOwner: 'other' });
    const start = clock;
    await expect(syncAll(SYNC, deps)).rejects.toThrow(SyncBusyError);
    await expect(syncEvent(SYNC, 'e1', deps)).rejects.toThrow(SyncBusyError);
    expect(clock - start).toBeLessThanOrEqual(2 * 45_000);
    expect(syncDoc()).toMatchObject({ state: 'active', error: '' });
    expect(db.dump(STATE)).toMatchObject({ lockOwner: 'other' });
  });

  it('takes over an expired lease', async () => {
    db.seed(STATE, { calendarId: 'cal1', lockedUntil: clock - 1, lockOwner: 'crashed' });
    db.seed('calevents/e1', calevent({ name: 'A' }));
    await syncEvent(SYNC, 'e1', deps);
    expect(ops()).toEqual(['patch']);
  });

  it('releases the lease when the run fails', async () => {
    db.seed('calevents/e1', calevent({ name: 'A' }));
    deps.google.patchEvent = vi.fn(async () => { throw new Error('boom'); });
    await expect(syncAll(SYNC, deps)).rejects.toThrow('boom');
    expect(db.dump(STATE)).toMatchObject({ calendarId: 'cal1', lockedUntil: 0 });
  });

  it('stays held through a run longer than its lifetime, state writes included', async () => {
    google.delete('cal1');
    const held: boolean[] = [];
    const insert = deps.google.insertEvent;
    deps.google.insertEvent = vi.fn(async (...args: Parameters<typeof insert>) => {
      held.push((db.dump(STATE)?.['lockedUntil'] as number) > clock);
      clock += 100_000;
      return insert(...args);
    });
    await syncAll(SYNC, deps);
    expect(held).toEqual([true, true]);
  });

  it('spaces writes of consecutive runs at least 120 ms apart', async () => {
    db.seed('calevents/e1', calevent({ name: 'A' }));
    await syncEvent(SYNC, 'e1', deps);
    db.seed('calevents/e2', calevent({ name: 'B' }));
    await syncEvent(SYNC, 'e2', deps);
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(120);
  });

  it('creates no calendar when the sync disappears during the run', async () => {
    google.delete('cal1');
    db.seed('calevents/e1', calevent({ name: 'A' }));
    const insert = deps.google.insertEvent;
    deps.google.patchEvent = vi.fn(async () => 'gone' as const);
    deps.google.insertEvent = vi.fn(async (...args: Parameters<typeof insert>) => {
      db.remove(`calendar-syncs/${SYNC}`);
      return insert(...args);
    });
    await syncEvent(SYNC, 'e1', deps);
    expect(created).toHaveLength(1);
    expect(syncDoc()).toBeUndefined();
  });

  it('makes a disconnect wait for the running sync, leaving no state behind', async () => {
    google.delete('cal1');
    const running = syncAll(SYNC, deps);
    const disconnect = withSyncLock(SYNC, async () => {
      await deleteState(SYNC);
      db.remove(`calendar-syncs/${SYNC}`);
    }, deps);
    await Promise.all([running, disconnect]);
    await syncAll(SYNC, deps);
    expect(db.dump(STATE)).toBeUndefined();
    expect(db.ids(`${STATE}/events`)).toEqual([]);
    expect(created).toHaveLength(2);
  });
});

describe('lastFullRunAt', () => {
  const lastRun = () => db.dump(STATE)?.['lastFullRunAt'];

  it('is set by a full run, on success and on failure', async () => {
    await syncAll(SYNC, deps);
    expect(lastRun()).toBe(clock);
    clock += 1000;
    deps.google.refreshAccess = vi.fn(async () => { throw new Error('x'); });
    await expect(syncAll(SYNC, deps)).rejects.toThrow();
    expect(lastRun()).toBe(clock);
  });

  it('survives single events, the lock and forgetting the state, and syncEvent does not move it', async () => {
    await syncAll(SYNC, deps);
    const at = lastRun();
    clock += 1000;
    db.seed('calevents/e1', calevent({ name: 'Regatta' }));
    await syncEvent(SYNC, 'e1', deps);
    await withSyncLock(SYNC, async () => deleteState(SYNC), deps);
    expect(lastRun()).toBe(at);
  });

  it('is not written for a sync that is not there', async () => {
    db.remove(`calendar-syncs/${SYNC}`);
    await syncAll(SYNC, deps);
    expect(db.dump(STATE)).toBeUndefined();
  });
});
