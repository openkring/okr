import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigCollection, SecurityActivityCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeFirestore, FakeQuery } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

const geoMock = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: (ip: string) => geoMock.lookup(ip),
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

const recordMock = vi.hoisted(() => ({ fail: false }));
vi.mock('./activity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./activity')>();
  return {
    ...actual,
    recordActivity: (...args: Parameters<typeof actual.recordActivity>) =>
      recordMock.fail ? Promise.reject(new Error('firestore down at 203.0.113.5')) : actual.recordActivity(...args),
  };
});

import { ACTIVITY_CHECK_BUDGET_MS, GEO_BUDGET_MS, checkActivity, countSince, loadActorContext, takeoverWithin24hOf } from './activity-check';
import type { ActorContext, Decision } from './activity-check';

const IP = '203.0.113.5';
const US = { country: 'US', asn: 7922, asnOrg: 'Comcast' };
const NOW = new Date('2026-12-14T10:15:00.000Z');
const hoursAgo = (h: number, now = NOW): Date => new Date(now.getTime() - h * 3_600_000);

let db: FakeFirestore;
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => ({ ...db.dump(`${SecurityActivityCollection}/${id}`), okey: id }) as unknown as SecurityActivityModel);

const RAISE: Decision = { type: 'exportBurst', rules: ['E1'], score: 40, raise: true };

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  recordMock.fail = false;
  geoMock.lookup.mockReset().mockResolvedValue(US);
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
  db.seed(`${UserCollection}/u1`, { personKey: 'p1', roles: { admin: true } });
  db.seed(`${AppConfigCollection}/scs`, { security: { allowedCountries: ['CH'] } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('checkActivity', () => {
  it('records the activity with geo and raises when decide says raise', async () => {
    let seen: ActorContext | undefined;
    await checkActivity(
      { type: 'export', tenants: ['scs'], uid: 'u1', userAgent: 'UA', impersonatedBy: 'admin1', details: { kind: 'csv', pii: 'true' }, count: 600 },
      IP,
      (ctx) => { seen = ctx; return RAISE; },
    );
    const [act] = activities();
    expect(act).toMatchObject({ type: 'export', uid: 'u1', personKey: 'p1', ip: IP, ...US });
    expect(act).not.toHaveProperty('count');
    expect(seen).toMatchObject({ uid: 'u1', personKey: 'p1', privileged: true, ip: IP, ...US, countryAllowed: false, takeoverWithin24h: false, activities: [] });
    expect(raiseMock.raise).toHaveBeenCalledTimes(1);
    expect(raiseMock.raise.mock.calls[0][0]).toEqual({
      type: 'exportBurst', tenants: ['scs'], subject: 'u1', rules: ['E1'], score: 40, activityKey: act.okey,
      fields: {
        uid: 'u1', personKey: 'p1', ip: IP, ...US, userAgent: 'UA',
        details: { kind: 'csv', pii: 'true', impersonatedBy: 'admin1' },
      },
      count: 600,
    });
  });

  it('passes no count for activities other than export and delete', async () => {
    await checkActivity({ type: 'print', tenants: ['scs'], uid: 'u1', count: 3 }, IP, () => RAISE);
    expect(raiseMock.raise.mock.calls[0][0]).not.toHaveProperty('count');
  });

  it('records but does not raise when raise is false', async () => {
    await checkActivity({ type: 'delete', tenants: ['scs'], uid: 'u1' }, IP, () => ({ ...RAISE, raise: false }));
    expect(activities()).toHaveLength(1);
    expect(raiseMock.raise).not.toHaveBeenCalled();
  });

  it('resolves without throwing when recordActivity throws', async () => {
    recordMock.fail = true;
    const decide = vi.fn(() => RAISE);
    await expect(checkActivity({ type: 'export', tenants: ['scs'], uid: 'u1' }, IP, decide)).resolves.toBeUndefined();
    expect(raiseMock.raise).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(IP);
  });

  it('resolves without throwing when decide or the raise throws', async () => {
    await expect(checkActivity({ type: 'export', tenants: ['scs'], uid: 'u1' }, IP, () => { throw new Error('x'); })).resolves.toBeUndefined();
    raiseMock.raise.mockRejectedValue(new Error('down'));
    await expect(checkActivity({ type: 'export', tenants: ['scs'], uid: 'u1' }, IP, () => RAISE)).resolves.toBeUndefined();
  });

  it('resolves within the budget when geo hangs', async () => {
    vi.useFakeTimers();
    geoMock.lookup.mockReturnValue(new Promise(() => undefined));
    let done = false;
    void checkActivity({ type: 'export', tenants: ['scs'], uid: 'u1' }, IP, () => ({ ...RAISE, raise: false })).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(GEO_BUDGET_MS - 1);
    expect(activities()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(activities()[0]).toMatchObject({ uid: 'u1', ip: IP, country: '', asn: 0, asnOrg: '' });
  });

  it('records with empty geo when geo rejects', async () => {
    geoMock.lookup.mockRejectedValue(new Error('mmdb corrupt'));
    await checkActivity({ type: 'export', tenants: ['scs'], uid: 'u1' }, IP, () => RAISE);
    expect(activities()[0]).toMatchObject({ uid: 'u1', country: '', asn: 0 });
    expect(raiseMock.raise).toHaveBeenCalledTimes(1);
  });

  it('never raises without a uid', async () => {
    await checkActivity({ type: 'export', tenants: ['scs'] }, IP, () => RAISE);
    expect(activities()).toHaveLength(1);
    expect(raiseMock.raise).not.toHaveBeenCalled();
  });

  it('resolves at the budget when the raise hangs', async () => {
    vi.useFakeTimers();
    raiseMock.raise.mockReturnValue(new Promise(() => undefined));
    let done = false;
    void checkActivity({ type: 'export', tenants: ['scs'], uid: 'u1' }, IP, () => RAISE).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(ACTIVITY_CHECK_BUDGET_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(ACTIVITY_CHECK_BUDGET_MS).toBe(2000);
    expect(log.warn).toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(IP);
  });

  it('without a uid reads nothing and still records with geo', async () => {
    const get = vi.spyOn(FakeQuery.prototype, 'get');
    let seen: ActorContext | undefined;
    await checkActivity({ type: 'export', tenants: ['scs'] }, IP, (ctx) => { seen = ctx; return { ...RAISE, raise: false }; });
    expect(get).not.toHaveBeenCalled();
    expect(seen).toMatchObject({ uid: '', personKey: '', privileged: false, countryAllowed: null, takeoverWithin24h: false, activities: [], ...US });
    expect(activities()[0]).toMatchObject({ country: 'US', ip: IP });
  });

  it('keeps the personKey of the activity', async () => {
    await checkActivity({ type: 'export', tenants: ['scs'], uid: 'u1', personKey: 'pX' }, IP, () => RAISE);
    expect(activities()[0].personKey).toBe('pX');
    expect(raiseMock.raise.mock.calls[0][0].fields.personKey).toBe('pX');
  });
});

describe('checkActivity: options of a caller that must not lose the alarm', () => {
  const act = { type: 'credentialChange', tenants: ['scs'], uid: 'u1' };

  it('waits for the given budget, also for the geo lookup', async () => {
    vi.useFakeTimers();
    geoMock.lookup.mockImplementation(() => new Promise((done) => { setTimeout(() => done(US), 3000); }));
    void checkActivity(act, IP, () => RAISE, { budgetMs: 30_000 });
    await vi.advanceTimersByTimeAsync(3100);
    expect(activities()[0]).toMatchObject(US);
    expect(raiseMock.raise).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('raises through the given function', async () => {
    const raise = vi.fn().mockResolvedValue(undefined);
    await checkActivity(act, IP, () => RAISE, { raise });
    expect(raise).toHaveBeenCalledTimes(1);
    expect(raiseMock.raise).not.toHaveBeenCalled();
  });

  it('raises an activity that could not be recorded only with raiseUnrecorded', async () => {
    recordMock.fail = true;
    await checkActivity(act, IP, () => RAISE, { id: 'a1' });
    expect(raiseMock.raise).not.toHaveBeenCalled();
    await checkActivity(act, IP, () => RAISE, { id: 'a1', raiseUnrecorded: true });
    expect(raiseMock.raise.mock.calls[0][0]).toMatchObject({ subject: 'u1', activityKey: 'a1' });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(IP);
  });

  it('raiseUnrecorded does not raise a repeat', async () => {
    await checkActivity(act, IP, () => RAISE, { id: 'a1', raiseUnrecorded: true });
    await checkActivity(act, IP, () => RAISE, { id: 'a1', raiseUnrecorded: true });
    expect(raiseMock.raise).toHaveBeenCalledTimes(1);
  });
});

describe('loadActorContext', () => {
  const seedEvent = (id: string, over: Record<string, unknown>): void =>
    db.seed(`${SecurityEventCollection}/${id}`, {
      uid: 'u1', type: 'signInForeign', severity: 'medium', status: 'open', createdAt: zurichStoreDateTime(hoursAgo(1)), ...over,
    });

  it('takeoverWithin24h ignores falsePositive, info and non-takeover types', async () => {
    seedEvent('e1', { status: 'falsePositive', severity: 'high' });
    seedEvent('e2', { severity: 'info' });
    seedEvent('e3', { type: 'exportBurst', severity: 'high' });
    seedEvent('e4', { createdAt: zurichStoreDateTime(hoursAgo(25)) });
    seedEvent('e5', { uid: 'u2' });
    expect((await loadActorContext('u1', 'scs', IP, NOW)).takeoverWithin24h).toBe(false);
    seedEvent('e6', { type: 'unusualSession', severity: 'low', status: 'acknowledged' });
    expect((await loadActorContext('u1', 'scs', IP, NOW)).takeoverWithin24h).toBe(true);
  });

  it('takeoverWithin24hOf is the same lookup, exported for the denial recorder', async () => {
    expect(await takeoverWithin24hOf('u1', NOW)).toBe(false);
    seedEvent('e1', { type: 'unusualSession', severity: 'low' });
    expect(await takeoverWithin24hOf('u1', NOW)).toBe(true);
    expect(await takeoverWithin24hOf('u2', NOW)).toBe(false);
  });

  it('reads at most 500 activities and 50 events', async () => {
    const limit = vi.spyOn(FakeQuery.prototype, 'limit');
    await loadActorContext('u1', 'scs', IP, NOW);
    expect(limit.mock.calls.map(([n]) => n).sort((a, b) => a - b)).toEqual([50, 500]);
  });

  it('loads the last 90 days of activities of the uid, newest first', async () => {
    const seed = (id: string, at: Date, uid = 'u1'): void => db.seed(`${SecurityActivityCollection}/${id}`, { uid, type: 'export', at: at.toISOString() });
    seed('a1', hoursAgo(2));
    seed('a2', hoursAgo(1));
    seed('a3', hoursAgo(91 * 24));
    seed('a4', hoursAgo(1), 'u2');
    const ctx = await loadActorContext('u1', 'scs', IP, NOW);
    expect(ctx.activities.map((a) => a.okey)).toEqual(['a2', 'a1']);
  });

  it('country allowed, unknown country and a missing user doc', async () => {
    geoMock.lookup.mockResolvedValue({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' });
    expect(await loadActorContext('u1', 'scs', IP, NOW)).toMatchObject({ countryAllowed: true, privileged: true, personKey: 'p1' });
    geoMock.lookup.mockResolvedValue({ country: '', asn: 0, asnOrg: '' });
    expect(await loadActorContext('u9', 'scs', IP, NOW)).toMatchObject({ countryAllowed: null, privileged: false, personKey: '' });
  });

  it('a failed read counts as empty', async () => {
    vi.spyOn(FakeQuery.prototype, 'get').mockRejectedValue(new Error('down'));
    const ctx = await loadActorContext('u1', 'scs', IP, NOW);
    expect(ctx).toMatchObject({ activities: [], takeoverWithin24h: false, privileged: true });
  });
});

describe('countSince', () => {
  const act = (type: string, at: Date, details: Record<string, string> = {}): SecurityActivityModel =>
    ({ type, at: at.toISOString(), details }) as SecurityActivityModel;
  const acts = [act('export', hoursAgo(0.5), { pii: 'true' }), act('export', hoursAgo(2)), act('print', hoursAgo(0.1)), act('export', hoursAgo(1))];

  it('counts activities of a type since the window start, with an optional predicate', () => {
    expect(countSince(acts, 'export', 3_600_000, NOW)).toBe(2);
    expect(countSince(acts, 'export', 3 * 3_600_000, NOW)).toBe(3);
    expect(countSince(acts, 'export', 3_600_000, NOW, (a) => a.details.pii === 'true')).toBe(1);
    expect(countSince([], 'export', 3_600_000, NOW)).toBe(0);
  });
});
