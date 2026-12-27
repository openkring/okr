import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

import { TokenRevokedError } from '../../external-doc/gdrive-client';
import { sealToken } from '../../external-doc/token-crypto';
import { googleEventId, type GcalEvent } from './map.logic';
import { PushDeps, syncAll, syncEvent } from './push';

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
    sleep: async ms => { clock += ms; },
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
    expect(db.dump(STATE)).toEqual({ calendarId: 'cal1' });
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

  it('makes no Google call the second time', async () => {
    await syncAll(SYNC, deps);
    clear();
    expect(await syncAll(SYNC, deps)).toEqual({ written: 0, removed: 0 });
    expect(ops()).toEqual([]);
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
    expect(db.dump(STATE)).toEqual({ calendarId: 'cal2' });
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
    expect(db.dump(STATE)).toEqual({ calendarId: 'cal2' });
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
