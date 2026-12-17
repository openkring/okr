import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppConfigCollection, KnownNetworksCollection, SecurityActivityCollection, SecurityCountersCollection, SecurityEventCollection, SessionCollection,
  TripCollection, UserCollection,
} from '@okr/shared-models';
import type { SecurityActivityModel, SecurityEventModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

const geoMock = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('./geo', () => ({ geoLookup: (ip: string) => geoMock.lookup(ip) }));

const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

import type { AuthLogEntry } from './auth-log';
import { hash16 } from './counters';
import { checkSignIns, recordSignIn } from './sign-in-check';

const NOW = new Date('2026-12-14T10:15:00.000Z'); // 11:15 in Zurich
const CH = { country: 'CH', asn: 3303, asnOrg: 'Swisscom' };
const US = { country: 'US', asn: 7922, asnOrg: 'Comcast' };
const CA = { country: 'CA', asn: 812, asnOrg: 'Rogers' };
const NONE = { country: '', asn: 0, asnOrg: '' };
/** the test networks by address */
const GEO: Record<string, typeof CH> = { '192.0.2.1': CH, '203.0.113.5': US, '203.0.113.6': CA };

const minutesAgo = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();

const entry = (over: Partial<AuthLogEntry> = {}): AuthLogEntry => ({
  id: 'e1', at: minutesAgo(5), email: 'anna@example.ch', uid: 'u1', ip: '203.0.113.5', userAgent: 'UA', outcome: 'ok', proxied: false, ...over,
});
const run = (entries: AuthLogEntry[] = [], now = NOW, deadline = Date.now() + 25_000): Promise<void> => checkSignIns({ now, entries, deadline });
const keyOf = (id: string): string => `log_${hash16(id)}`;

let db: FakeFirestore;
const activity = (id: string): SecurityActivityModel => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel;
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel);
const claims = (): string[] => db.ids(SecurityCountersCollection);
const claimOf = (id: string): string => `raised_${hash16(`signin|${keyOf(id)}`)}`;
const seedSession = (at: string, over: Record<string, unknown> = {}): void =>
  db.seed(`${SecurityActivityCollection}/s1`, { type: 'sessionStart', uid: 'u1', asn: US.asn, at, ...over });

/** Makes reading `users/<uid>` fail the given number of times. */
function failUser(uid: string, times: number): void {
  const collection = db.collection.bind(db);
  let left = times;
  vi.spyOn(db, 'collection').mockImplementation((path) => {
    const ref = collection(path);
    if (path === UserCollection) {
      const doc = ref.doc.bind(ref);
      ref.doc = (id) => {
        if (id === uid && left-- > 0) throw Object.assign(new Error('u1 anna@example.ch 203.0.113.5'), { code: 'unavailable' });
        return doc(id);
      };
    }
    return ref;
  });
}

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  log.warn.mockReset();
  log.error.mockReset();
  geoMock.lookup.mockReset().mockImplementation(async (ip: string) => GEO[ip] ?? NONE);
  pushMock.notify.mockReset().mockResolvedValue(true);
  db.seed(`${UserCollection}/u1`, { tenants: ['scs', 'gss'], roles: { registered: true }, personKey: 'p1', loginEmail: 'anna@example.ch' });
  db.seed(`${UserCollection}/u2`, { tenants: ['scs'], roles: { registered: true }, personKey: 'p2', loginEmail: 'beat@example.ch' });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('recordSignIn', () => {
  it('stores person, all tenants, network, method and user agent', async () => {
    await recordSignIn({ uid: 'u1', method: 'passkey', at: minutesAgo(1), ip: '203.0.113.5', userAgent: 'x'.repeat(600) });
    const [id] = db.ids(SecurityActivityCollection);
    expect(activity(id)).toMatchObject({
      type: 'signIn', uid: 'u1', personKey: 'p1', loginName: 'anna@example.ch', tenants: ['scs', 'gss'], at: minutesAgo(1),
      authMethod: 'passkey', functionName: 'passkey', ip: '203.0.113.5', ...US, userAgent: 'x'.repeat(512),
    });
  });

  it('never throws and logs the error code only', async () => {
    failUser('u1', 1);
    await expect(recordSignIn({ uid: 'u1', method: 'loginId', at: minutesAgo(1), ip: '203.0.113.5', userAgent: 'UA' })).resolves.toBeUndefined();
    geoMock.lookup.mockRejectedValue(new Error('203.0.113.5 of u1'));
    await recordSignIn({ uid: 'u1', method: 'loginId', at: minutesAgo(1), ip: '203.0.113.5', userAgent: 'UA' });
    const logged = JSON.stringify([log.warn.mock.calls, log.error.mock.calls]);
    expect(logged).toContain('(unavailable)');
    expect(logged).not.toMatch(/u1|anna|203\.0/);
    expect(db.ids(SecurityActivityCollection)).toEqual([]);
  });
});

describe('checkSignIns: recording the log entries', () => {
  it('a log entry becomes one signIn activity even when read twice', async () => {
    await run([entry()]);
    const first = activity(keyOf('e1'));
    db.seed(`${UserCollection}/u1`, { tenants: ['scs'], loginEmail: 'new@example.ch' });
    await run([entry()]);
    expect(db.ids(SecurityActivityCollection)).toEqual([keyOf('e1')]);
    expect(first).toMatchObject({ type: 'signIn', uid: 'u1', authMethod: 'password', functionName: 'securitySweep', at: minutesAgo(5) });
    expect(activity(keyOf('e1'))).toEqual(first);
    expect(geoMock.lookup).toHaveBeenCalledTimes(1);
  });

  it('a proxied log entry records no signIn', async () => {
    await run([
      entry({ id: 'a', proxied: true }), entry({ id: 'b', outcome: 'failed', uid: '' }), entry({ id: 'c', outcome: 'other', uid: '' }), entry({ id: 'd', uid: '' }),
    ]);
    expect(db.ids(SecurityActivityCollection)).toEqual([]);
  });

  it('records many entries, also more than one read of known ones takes', async () => {
    const many = Array.from({ length: 310 }, (_, i) => entry({ id: `m${i}`, ip: '192.0.2.1' }));
    await run(many);
    await run([...many, entry({ id: 'new', ip: '192.0.2.1' })]);
    expect(db.ids(SecurityActivityCollection)).toHaveLength(311);
    expect(geoMock.lookup).toHaveBeenCalledTimes(311);
  });

  it('a sign-in of a uid without users doc is recorded under system and not checked', async () => {
    await run([entry({ uid: 'ghost' })]);
    expect(activity(keyOf('e1'))).toMatchObject({ uid: 'ghost', tenants: ['system'], personKey: '' });
    expect(events()).toEqual([]);
    expect(db.ids(KnownNetworksCollection)).toEqual([]);
  });
});

describe('checkSignIns: which sign-ins are checked', () => {
  it.each([['2 minutes before', 7], ['at the same time', 5], ['10 minutes after', -5]])(
    'a sign-in with a session on the same network is not checked again (session %s)', async (_name, min) => {
      seedSession(minutesAgo(min));
      await run([entry()]);
      expect(events()).toEqual([]);
      expect(claims()).toEqual([]);
      expect(db.ids(KnownNetworksCollection)).toEqual([]);
    });

  it.each([
    ['too early', { at: minutesAgo(7.1) }],
    ['too late', { at: minutesAgo(-5.1) }],
    ['another network', { asn: CH.asn }],
    ['another user', { uid: 'u2' }],
    ['a heartbeat', { type: 'sessionHeartbeat' }],
  ])('a session that does not cover it: %s', async (_name, over) => {
    seedSession(minutesAgo(5), over);
    await run([entry()]);
    expect(events()).toHaveLength(1);
  });

  it('missing geo data on both sides counts as the same network', async () => {
    db.seed(`${KnownNetworksCollection}/u1`, { asns: [], devices: [], countries: [] });
    seedSession(minutesAgo(5), { asn: 0 });
    await run([entry({ ip: '198.51.100.9' })]);
    expect(claims()).toEqual([]);
  });

  it('a sign-in younger than 3 minutes waits for the next run', async () => {
    await run([entry({ at: minutesAgo(2.9) })]);
    expect(activity(keyOf('e1')).type).toBe('signIn');
    expect(claims()).toEqual([]);
    await run([], new Date(NOW.getTime() + 10 * 60_000));
    expect(events()).toHaveLength(1);
  });

  it('checks from 3 to 35 minutes of age', async () => {
    await run([entry({ id: 'old', at: minutesAgo(35.1) })]);
    expect(claims()).toEqual([]);
    await run([entry({ id: 'young', at: minutesAgo(3) }), entry({ id: 'oldest', uid: 'u2', at: minutesAgo(35) })]);
    expect(claims().sort()).toEqual([claimOf('young'), claimOf('oldest')].sort());
  });

  it('each sign-in is checked once', async () => {
    await run([entry()]);
    await run([entry()], new Date(NOW.getTime() + 10 * 60_000));
    expect(events()).toEqual([expect.objectContaining({ count: 1 })]);
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
  });

  it('evaluates the newest sign-in per user and network; the others do not come back', async () => {
    const list = [entry({ id: 'n', at: minutesAgo(4) }), entry({ id: 'm', at: minutesAgo(6) }), entry({ id: 'o', at: minutesAgo(8) }), entry({ id: 'x', uid: 'u2' })];
    await run(list);
    expect(events().map((e) => [e.uid, e.count]).sort()).toEqual([['u1', 1], ['u2', 1]]);
    expect(events().find((e) => e.uid === 'u1')?.activityKeys).toEqual([keyOf('n')]);
    // an app session that now covers the newest must not bring the older ones back
    seedSession(new Date(NOW.getTime() + 4 * 60_000).toISOString());
    await run(list, new Date(NOW.getTime() + 10 * 60_000));
    expect(pushMock.notify).toHaveBeenCalledTimes(2);
  });

  it('an older uncovered sign-in is checked although the newest is covered', async () => {
    seedSession(minutesAgo(4));
    await run([entry({ id: 'app', at: minutesAgo(4) }), entry({ id: 'direct', at: minutesAgo(25) })]);
    expect(events()).toEqual([expect.objectContaining({ activityKeys: [keyOf('direct')] })]);
  });
});

describe('checkSignIns: the evaluation', () => {
  it('a foreign sign-in without a session raises signInForeign', async () => {
    await run([entry()]);
    expect(events()).toEqual([expect.objectContaining({
      type: 'signInForeign', rules: ['foreign'], score: 60, uid: 'u1', personKey: 'p1', loginName: 'anna@example.ch', tenants: ['scs', 'gss'],
      ip: '203.0.113.5', ...US, userAgent: 'UA', activityKeys: [keyOf('e1')], details: { method: 'password' },
    })]);
    expect(pushMock.notify).toHaveBeenCalledExactlyOnceWith({ ...events()[0], okey: db.ids(SecurityEventCollection)[0] });
  });

  it('also checks sign-ins our login functions recorded, without any log entry', async () => {
    await recordSignIn({ uid: 'u1', method: 'loginId', at: minutesAgo(5), ip: '203.0.113.5', userAgent: 'UA' });
    await run();
    expect(events()).toEqual([expect.objectContaining({ type: 'signInForeign', details: { method: 'loginId' } })]);
  });

  it('takes the allowed countries from the first tenant', async () => {
    db.seed(`${AppConfigCollection}/gss`, { security: { allowedCountries: ['US'] } });
    await run([entry()]);
    expect(events()).toHaveLength(1);
    db.seed(`${AppConfigCollection}/scs`, { security: { allowedCountries: ['CA'] } });
    await run([entry({ id: 'e2', uid: 'u2', ip: '203.0.113.6' })]);
    expect(events()).toHaveLength(1);
  });

  it('files the event under the hour of the sign-in', async () => {
    await run([entry({ at: minutesAgo(20) })]);
    expect(events()[0].dedupeKey).toBe('u1|signInForeign|2026121409');
  });

  it('finds the latest open trip over all tenants of the user', async () => {
    const trip = { type: 'logbuch', state: 'open', isArchived: false, startDate: '20261214', participants: [{ key: 'p1' }] };
    db.seed(`${TripCollection}/t1`, { ...trip, tenants: ['scs'], startTime: '09:00' });
    db.seed(`${TripCollection}/t2`, { ...trip, tenants: ['gss'], startTime: '10:30' });
    db.seed(`${TripCollection}/t3`, { ...trip, tenants: ['other'], startTime: '10:45' });
    await run([entry({ ip: '192.0.2.1' })]);
    expect(events()).toEqual([expect.objectContaining({
      type: 'signInWhileRowing', details: { method: 'password', tripStartedAt: '2026-12-14T09:30:00.000Z' },
    })]);
  });

  describe('sees the other sessions as they were at the time of the sign-in', () => {
    const at = minutesAgo(30); // 10:45 in Zurich
    const seed = (over: Record<string, unknown>): void => db.seed(`${SessionCollection}/x`, { userKey: 'u1', isActive: true, country: 'DE', asn: 3320, ...over });
    const check = async (): Promise<string[][]> => {
      await run([entry({ ip: '192.0.2.1', at })]);
      return events().map((e) => e.rules);
    };

    it('one that is still running', async () => {
      seed({ startedAt: '20261214100000', lastSeenAt: '20261214111400' });
      expect(await check()).toEqual([['travel', 'parallel']]);
    });
    it('one last seen 1 h 50 before', async () => {
      seed({ startedAt: '20261214080000', lastSeenAt: '20261214085500' });
      expect(await check()).toEqual([['travel']]);
    });
    it('not one that started later', async () => {
      seed({ startedAt: '20261214110000', lastSeenAt: '20261214111400' });
      expect(await check()).toEqual([]);
    });
  });

  it('the network is remembered after the check', async () => {
    const old = { firstSeen: minutesAgo(600), lastSeen: minutesAgo(600) };
    db.seed(`${KnownNetworksCollection}/u1`, { asns: [{ asn: 3303, ...old }], devices: [{ device: 'safari|ios|web', ...old }], countries: [] });
    await run([entry()]);
    expect(events()[0].rules).toEqual(['foreign', 'newNet']); // unknown while it was checked, and no device rule
    const seen = { firstSeen: NOW.toISOString(), lastSeen: NOW.toISOString() };
    expect(db.dump(`${KnownNetworksCollection}/u1`)).toMatchObject({
      asns: [{ asn: 3303, ...old }, { asn: 7922, ...seen }], devices: [{ device: 'safari|ios|web', ...old }], countries: [{ country: 'US', ...seen }],
    });
  });
});

describe('checkSignIns: failures and time', () => {
  it('a failed check is released, does not stop the others and fails the step', async () => {
    await recordSignIn({ uid: 'u1', method: 'loginId', at: minutesAgo(6), ip: '203.0.113.5', userAgent: 'UA' });
    failUser('u1', 1);
    await expect(run([entry({ id: 'e2', uid: 'u2' })])).rejects.toMatchObject({ code: 'unavailable' });
    expect(events().map((e) => e.uid)).toEqual(['u2']);
    expect(claims()).toEqual([claimOf('e2')]);
    expect(JSON.stringify(log.error.mock.calls)).not.toMatch(/u1|anna|203\.0/);
    await run();
    expect(events().map((e) => e.uid).sort()).toEqual(['u1', 'u2']);
  });

  it('claims nothing after the deadline and fails with deadline; the next run checks the rest', async () => {
    pushMock.notify.mockImplementation(async () => { vi.setSystemTime(Date.now() + 26_000); return true; });
    const list = [entry({ id: 'later', at: minutesAgo(5) }), entry({ id: 'first', uid: 'u2', at: minutesAgo(9) })];
    await expect(run(list)).rejects.toMatchObject({ code: 'deadline' });
    expect(events().map((e) => e.uid)).toEqual(['u2']);
    expect(claims()).toEqual([claimOf('first')]);
    await run(list);
    expect(events().map((e) => e.uid).sort()).toEqual(['u1', 'u2']);
  });

  it('records nothing after the deadline', async () => {
    await expect(run([entry()], NOW, Date.now())).rejects.toMatchObject({ code: 'deadline' });
    expect(db.ids(SecurityActivityCollection)).toEqual([]);
  });
});
