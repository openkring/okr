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

const authMock = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => authMock }));

const geoMock = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: (ip: string) => geoMock.lookup(ip),
}));

const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

import type { AuthLogEntry } from './auth-log';
import { counterId, hash16 } from './counters';
import { checkSignIns, recordSignIn } from './sign-in-check';

const NOW = new Date('2026-12-14T10:15:00.000Z'); // 11:15 in Zurich
const CH = { country: 'CH', asn: 3303, asnOrg: 'Swisscom' };
const US = { country: 'US', asn: 7922, asnOrg: 'Comcast' };
const CA = { country: 'CA', asn: 812, asnOrg: 'Rogers' };
const NONE = { country: '', asn: 0, asnOrg: '' };
/** the test networks by address */
const GOOGLE = { country: 'US', asn: 396982, asnOrg: 'Google LLC' };
const GEO: Record<string, typeof CH> = { '192.0.2.1': CH, '203.0.113.5': US, '203.0.113.6': CA, '198.51.100.1': GOOGLE };

const minutesAgo = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();

const entry = (over: Partial<AuthLogEntry> = {}): AuthLogEntry => ({
  id: 'e1', at: minutesAgo(5), email: 'anna@example.ch', uid: 'u1', ip: '203.0.113.5', userAgent: 'UA', outcome: 'ok', proxied: false, ...over,
});
const run = (signIns: AuthLogEntry[] = [], now = NOW, deadline = Date.now() + 25_000): Promise<void> => checkSignIns({ now, entries: [], signIns, deadline, report: (name, what) => void reported.push(`${name}: ${what}`) });
const keyOf = (id: string): string => `log_${hash16(id)}`;

let db: FakeFirestore;
let reported: string[];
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
  reported = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  log.warn.mockReset();
  log.error.mockReset();
  geoMock.lookup.mockReset().mockImplementation(async (ip: string) => GEO[ip] ?? NONE);
  pushMock.notify.mockReset().mockResolvedValue(true);
  authMock.getUser.mockReset().mockResolvedValue({ metadata: { creationTime: 'Tue, 01 Dec 2026 00:00:00 GMT' } });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs', 'gss'], roles: { registered: true }, personKey: 'p1', loginEmail: 'anna@example.ch' });
  db.seed(`${UserCollection}/u2`, { tenants: ['scs'], roles: { registered: true }, personKey: 'p2', loginEmail: 'beat@example.ch' });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('recordSignIn', () => {
  it('stores person, all tenants, address, method and user agent, without a geo lookup', async () => {
    await recordSignIn({ uid: 'u1', method: 'passkey', at: minutesAgo(1), ip: '203.0.113.5', userAgent: 'x'.repeat(600) });
    const [id] = db.ids(SecurityActivityCollection);
    expect(activity(id)).toMatchObject({
      type: 'signIn', uid: 'u1', personKey: 'p1', loginName: 'anna@example.ch', tenants: ['scs', 'gss'], at: minutesAgo(1),
      authMethod: 'passkey', functionName: 'passkey', ip: '203.0.113.5', ...NONE, userAgent: 'x'.repeat(512),
    });
    expect(geoMock.lookup).not.toHaveBeenCalled();
  });

  it('never throws and logs the error code only', async () => {
    failUser('u1', 1);
    await expect(recordSignIn({ uid: 'u1', method: 'loginId', at: minutesAgo(1), ip: '203.0.113.5', userAgent: 'UA' })).resolves.toBeUndefined();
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

  describe('entries that look like our own server', () => {
    /** what loginWithLoginId recorded, `seconds` after the entry */
    const ownRecord = (seconds: number, over: Record<string, unknown> = {}, id = 'own'): void => db.seed(`${SecurityActivityCollection}/${id}`, {
      type: 'signIn', authMethod: 'loginId', uid: 'u1', at: new Date(Date.parse(minutesAgo(5)) + seconds * 1000).toISOString(), ...CH, ip: '192.0.2.1', ...over,
    });
    const google = (over: Partial<AuthLogEntry> = {}): AuthLogEntry => entry({ proxied: true, ip: '198.51.100.1', ...over });

    it.each([['our own server', '198.51.100.1'], ['an unknown network', '198.51.100.9']])('%s: not recorded when our own record exists', async (_name, ip) => {
      ownRecord(1);
      await run([google({ ip })]);
      expect(db.ids(SecurityActivityCollection)).toEqual(['own']);
    });

    it('checks one without a record of ours: its caller set the flag', async () => {
      await run([google()]);
      expect(activity(keyOf('e1'))).toMatchObject({ authMethod: 'password', ...GOOGLE });
      expect(events()).toEqual([expect.objectContaining({ type: 'signInForeign', activityKeys: [keyOf('e1')] })]);
    });

    it.each<[string, number, Record<string, unknown>]>([
      ['of another user', 1, { uid: 'u2' }], ['of a passkey', 1, { authMethod: 'passkey' }], ['of a password sign-in', 1, { authMethod: 'password' }],
      ['too late', 31, {}], ['too early', -6, {}],
    ])('a record %s does not excuse it', async (_name, seconds, over) => {
      ownRecord(seconds, over);
      await run([google()]);
      expect(db.ids(SecurityActivityCollection)).toContain(keyOf('e1'));
    });

    it('the password check of a step-up is ours: its record excuses the entry', async () => {
      ownRecord(1, { type: 'stepUp', authMethod: 'password' });
      await run([google()]);
      expect(db.ids(SecurityActivityCollection)).toEqual(['own']);
      expect(events()).toEqual([]);
    });

    it('the password check of a blocked sign-in is ours: no second event', async () => {
      ownRecord(1, { type: 'blockedSignIn' });
      await run([google()]);
      expect(db.ids(SecurityActivityCollection)).toEqual(['own']);
      expect(events()).toEqual([]);
    });

    it('a blocked sign-in that did not go through our server excuses nothing', async () => {
      ownRecord(1, { type: 'blockedSignIn', authMethod: 'password' });
      await run([google()]);
      expect(db.ids(SecurityActivityCollection)).toContain(keyOf('e1'));
    });

    it('a step-up by passkey asks no password, so it excuses nothing', async () => {
      ownRecord(1, { type: 'stepUp', authMethod: 'passkey' });
      await run([google()]);
      expect(db.ids(SecurityActivityCollection)).toContain(keyOf('e1'));
    });

    it.each([-5, 30])('a record %i s after the entry excuses it', async (seconds) => {
      ownRecord(seconds);
      await run([google()]);
      expect(db.ids(SecurityActivityCollection)).toEqual(['own']);
    });

    it('a record excuses one entry only, the nearest', async () => {
      ownRecord(1);
      await run([google({ id: 'far', at: new Date(Date.parse(minutesAgo(5)) - 10_000).toISOString() }), google({ id: 'near' })]);
      expect(db.ids(SecurityActivityCollection).sort()).toEqual([keyOf('far'), 'own'].sort());
    });

    it('waits for the record while the entry is younger than 3 minutes', async () => {
      const young = google({ at: minutesAgo(2) });
      await run([young]);
      expect(db.ids(SecurityActivityCollection)).toEqual([]);
      await run([young], new Date(NOW.getTime() + 10 * 60_000));
      expect(db.ids(SecurityActivityCollection)).toEqual([keyOf('e1')]);
    });

    it('finds the record of an entry from the start of the log window', async () => {
      ownRecord(0, { at: minutesAgo(69) });
      await run([google({ at: minutesAgo(69) })]);
      expect(db.ids(SecurityActivityCollection)).toEqual(['own']);
    });

    it('leaves them for the next run when the records cannot be read, and goes on with the others', async () => {
      const collection = db.collection.bind(db);
      let left = 1;
      vi.spyOn(db, 'collection').mockImplementation((path) => {
        const ref = collection(path);
        const where = ref.where.bind(ref);
        ref.where = (...args) => {
          if (path === SecurityActivityCollection && left-- > 0) throw Object.assign(new Error('x'), { code: 'unavailable' });
          return where(...args);
        };
        return ref;
      });
      await expect(run([google(), entry({ id: 'e2', uid: 'u2' })])).rejects.toMatchObject({ code: 'unavailable' });
      expect(db.ids(SecurityActivityCollection)).toEqual([keyOf('e2')]);
      expect(events().map((e) => e.uid)).toEqual(['u2']);
    });
  });

  describe('entries that beforeSignIn refused', () => {
    /** what beforeSignIn recorded, `seconds` after the entry; its event is raised already */
    const refused = (seconds = 1, over: Record<string, unknown> = {}, id = 'refused'): void => db.seed(`${SecurityActivityCollection}/${id}`, {
      type: 'blockedSignIn', authMethod: 'password', uid: 'u1', at: new Date(Date.parse(minutesAgo(5)) + seconds * 1000).toISOString(), ...US, ip: '203.0.113.5', ...over,
    });

    it('no second event for a sign-in that was refused', async () => {
      refused();
      await run([entry()]);
      expect(db.ids(SecurityActivityCollection)).toEqual(['refused']);
      expect(events()).toEqual([]);
    });

    it.each<[string, number, Record<string, unknown>]>([
      ['of another user', 1, { uid: 'u2' }], ['of another network', 1, { ip: '203.0.113.6' }], ['by Benutzername', 1, { authMethod: 'loginId' }], ['too late', 31, {}], ['too early', -6, {}],
    ])('a refusal %s does not excuse it', async (_name, seconds, over) => {
      refused(seconds, over);
      await run([entry()]);
      expect(db.ids(SecurityActivityCollection)).toContain(keyOf('e1'));
    });

    it('a refusal excuses one entry only', async () => {
      refused();
      await run([entry(), entry({ id: 'e2' })]);
      expect(db.ids(SecurityActivityCollection)).toHaveLength(2);
    });

    it('records and checks the entry when the refusals cannot be read', async () => {
      refused();
      const collection = db.collection.bind(db);
      vi.spyOn(db, 'collection').mockImplementation((path) => {
        const ref = collection(path);
        const where = ref.where.bind(ref);
        ref.where = (...args) => {
          if (args[2] === 'blockedSignIn') throw Object.assign(new Error('x'), { code: 'unavailable' });
          return where(...args);
        };
        return ref;
      });
      await expect(run([entry()])).rejects.toMatchObject({ code: 'unavailable' });
      expect(db.ids(SecurityActivityCollection)).toContain(keyOf('e1'));
    });
  });

  it('a proxied log entry of any other network is recorded and checked', async () => {
    await run([entry({ proxied: true })]);
    expect(activity(keyOf('e1'))).toMatchObject({ authMethod: 'password', ...US });
    expect(events()).toHaveLength(1);
  });

  it('an entry that is no success, or has no uid, records no signIn', async () => {
    await run([
      entry({ id: 'b', outcome: 'failed', uid: '' }), entry({ id: 'c', outcome: 'other', uid: '' }), entry({ id: 'd', uid: '' }),
    ]);
    expect(db.ids(SecurityActivityCollection)).toEqual([]);
  });

  it('records many entries, also more than one read of known ones takes', async () => {
    const many = Array.from({ length: 310 }, (_, i) => entry({ id: `m${i}`, ip: '192.0.2.1' }));
    await run(many);
    await run([...many, entry({ id: 'new', ip: '192.0.2.1' })]);
    expect(db.ids(SecurityActivityCollection)).toHaveLength(311);
    expect(geoMock.lookup).toHaveBeenCalledTimes(2); // the one address, once per run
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
    seedSession(minutesAgo(20), { asn: 0 });
    await run([entry({ ip: '198.51.100.9', at: minutesAgo(20) })]);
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

  it('adds the missing geo data before comparing, once per address, and stores it', async () => {
    for (const [uid, min] of [['u1', 5], ['u2', 6]] as const) await recordSignIn({ uid, method: 'loginId', at: minutesAgo(min), ip: '203.0.113.5', userAgent: 'UA' });
    seedSession(minutesAgo(5)); // covers u1, but only once its network is known
    await run();
    expect(events().map((e) => e.uid)).toEqual(['u2']);
    expect(geoMock.lookup).toHaveBeenCalledTimes(1);
    for (const id of db.ids(SecurityActivityCollection).filter((i) => i !== 's1')) expect(activity(id)).toMatchObject(US);
    await run();
    expect(geoMock.lookup).toHaveBeenCalledTimes(1);
  });

  it('waits up to 15 minutes for the network of a sign-in, then checks it without', async () => {
    await recordSignIn({ uid: 'u1', method: 'loginId', at: minutesAgo(14.9), ip: '198.51.100.9', userAgent: 'UA' });
    await run();
    expect(claims()).toEqual([]);
    await run([], new Date(NOW.getTime() + 6_000));
    expect(events()).toEqual([]);
    expect(claims()).toHaveLength(1);
  });

  it('a sign-in whose network becomes known while it waits is checked with it', async () => {
    await recordSignIn({ uid: 'u1', method: 'loginId', at: minutesAgo(5), ip: '203.0.113.5', userAgent: 'UA' });
    geoMock.lookup.mockResolvedValue(NONE);
    await run();
    expect(claims()).toEqual([]);
    geoMock.lookup.mockResolvedValue(US);
    await run([], new Date(NOW.getTime() + 10 * 60_000));
    expect(events()).toEqual([expect.objectContaining({ type: 'signInForeign', ...US })]);
  });

  it('a sign-in from an allowed country does not settle a foreign one on the same network', async () => {
    GEO['198.51.100.2'] = { ...US, country: 'CH' };
    await run([entry({ id: 'swiss', at: minutesAgo(4), ip: '198.51.100.2' }), entry({ id: 'foreign', at: minutesAgo(8) })]);
    expect(events()).toEqual([expect.objectContaining({ type: 'signInForeign', activityKeys: [keyOf('foreign')] })]);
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

  it('looks the account up for a password reset and long disuse, relative to the sign-in', async () => {
    authMock.getUser.mockResolvedValue({ // reset 59.5 min before the sign-in
      tokensValidAfterTime: 'Mon, 14 Dec 2026 09:10:30 GMT', metadata: { creationTime: 'Wed, 01 Jan 2025 00:00:00 GMT' },
    });
    db.seed(`${SecurityCountersCollection}/${counterId('resetRequested', 'account', 'u1', '2026121409')}`, { m: { '05': 1 } });
    db.seed(`${KnownNetworksCollection}/u1`, { asns: [{ asn: 3303, firstSeen: minutesAgo(9999), lastSeen: minutesAgo(9999) }], devices: [] });
    // a session that started after the sign-in does not hide the long disuse
    db.seed(`${SessionCollection}/later`, { userKey: 'u1', asn: 3303, country: 'US', startedAt: '20261214111200', lastSeenAt: '20261214111200' });
    await run([entry()]);
    expect(events().map((e) => e.rules)).toEqual([['foreign', 'newNet', 'pwReset', 'dormant']]);
    expect(authMock.getUser).toHaveBeenCalledExactlyOnceWith('u1');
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
  it.each([['signIn', 'signInActivities'], ['sessionStart', 'sessionActivities']])('reads the newest 5000 activities of type %s and reports when there are more', async (type, name) => {
    for (let i = 0; i < 5000; i++) db.seed(`${SecurityActivityCollection}/f${i}`, { type, uid: 'flood', at: minutesAgo(1), asn: 1, country: 'CH', ip: 'x' });
    await run([entry()]);
    expect(events()).toHaveLength(type === 'signIn' ? 0 : 1); // with 5000 newer sign-ins ours is the one left out
    expect(reported).toEqual(type === 'signIn' ? [`${name}: truncated`] : []);
    db.seed(`${SecurityActivityCollection}/more`, { type, uid: 'flood', at: minutesAgo(1), asn: 1, country: 'CH', ip: 'x' });
    reported = [];
    await run();
    expect(reported).toEqual([`${name}: truncated`]);
  });

  it('activities of other types do not use up the limit', async () => {
    for (let i = 0; i < 5001; i++) db.seed(`${SecurityActivityCollection}/h${i}`, { type: 'sessionHeartbeat', uid: 'u1', at: minutesAgo(1) });
    await run([entry()]);
    expect(events()).toHaveLength(1);
    expect(reported).toEqual([]);
  });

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

  it('goes on with the check when recording uses up its 10 s, and fails with deadline', async () => {
    await recordSignIn({ uid: 'u2', method: 'loginId', at: minutesAgo(6), ip: '203.0.113.5', userAgent: 'UA' });
    geoMock.lookup.mockImplementation(async (ip: string) => {
      if (ip === '192.0.2.1') vi.setSystemTime(NOW.getTime() + 11_000);
      return GEO[ip] ?? NONE;
    });
    const flood = Array.from({ length: 50 }, (_, i) => entry({ id: `f${i}`, ip: '192.0.2.1' }));
    await expect(run(flood)).rejects.toMatchObject({ code: 'deadline' });
    expect(events().map((e) => e.uid)).toEqual(['u2']);
    const recorded = db.ids(SecurityActivityCollection).length - 1;
    expect(recorded).toBeGreaterThan(0);
    expect(recorded).toBeLessThan(50);
  });

  it('counts the addresses of one IPv6 /64 as one when it puts the newest first', async () => {
    geoMock.lookup.mockImplementation(async () => { vi.setSystemTime(NOW.getTime() + 11_000); return CH; });
    const flood = Array.from({ length: 50 }, (_, i) => entry({ id: `f${i}`, ip: `2001:db8:1:2::${i + 1}` }));
    await run([...flood, entry({ id: 'direct', uid: 'u2' })]).catch(() => undefined);
    expect(db.ids(SecurityActivityCollection)).toContain(keyOf('direct'));
  });

  describe('the flood of one account, from ever new networks, leaves the others their turn', () => {
    const networkNo = (ip: string): number => Number(ip.split('.')[3]);
    const own = (i: number, over: Partial<AuthLogEntry> = {}): AuthLogEntry => entry({ id: `f${i}`, ip: `100.64.0.${i}`, at: minutesAgo(30), ...over });

    it('when recording the log', async () => {
      geoMock.lookup.mockImplementation(async () => { vi.setSystemTime(NOW.getTime() + 11_000); return CH; });
      const flood = Array.from({ length: 50 }, (_, i) => own(i));
      await run([...flood, entry({ id: 'other', uid: 'u2' })]).catch(() => undefined);
      expect(db.ids(SecurityActivityCollection)).toContain(keyOf('other'));
    });

    it('when checking', async () => {
      geoMock.lookup.mockImplementation(async (ip: string) => ({ ...US, asn: 1000 + networkNo(ip) }));
      pushMock.notify.mockImplementation(async () => { vi.setSystemTime(Date.now() + 13_000); return true; }); // time for two
      const flood = Array.from({ length: 10 }, (_, i) => own(i));
      await run([...flood, entry({ id: 'other', uid: 'u2', at: minutesAgo(4) })]).catch(() => undefined);
      expect(events().map((e) => e.uid).sort()).toEqual(['u1', 'u2']);
    });

    it('when adding missing networks, which also leaves time for the check', async () => {
      for (let i = 0; i < 40; i++) {
        db.seed(`${SecurityActivityCollection}/a${String(i).padStart(2, '0')}`, { type: 'signIn', uid: 'u1', at: minutesAgo(4), ip: `100.64.0.${i}`, country: '', asn: 0 });
      }
      db.seed(`${SecurityActivityCollection}/other`, { type: 'signIn', uid: 'u2', at: minutesAgo(20), ip: '203.0.113.5', country: '', asn: 0, authMethod: 'loginId', tenants: ['scs'] });
      geoMock.lookup.mockImplementation(async (ip: string) => {
        if (ip !== '203.0.113.5') vi.setSystemTime(Date.now() + 700); // 20 at once take more than half of the 25 s
        return US;
      });
      await run().catch(() => undefined);
      expect(activity('other')).toMatchObject(US);
      expect(events().map((e) => e.uid)).toContain('u2');
    });
  });

  it('records the newest entry of each user and address first', async () => {
    geoMock.lookup.mockImplementation(async (ip: string) => {
      vi.setSystemTime(NOW.getTime() + 11_000);
      return GEO[ip] ?? NONE;
    });
    const flood = Array.from({ length: 50 }, (_, i) => entry({ id: `f${i}`, ip: '192.0.2.1' }));
    await run([...flood, entry({ id: 'direct', uid: 'u2' }), entry({ id: 'other', at: minutesAgo(6) })]).catch(() => undefined);
    expect(db.ids(SecurityActivityCollection)).toEqual(expect.arrayContaining([keyOf('f0'), keyOf('direct'), keyOf('other')]));
  });

  it('an entry that could not be recorded does not stop the others and fails the step', async () => {
    failUser('u1', 1);
    await expect(run([entry(), entry({ id: 'e2', uid: 'u2' })])).rejects.toMatchObject({ code: 'unavailable' });
    expect(db.ids(SecurityActivityCollection)).toEqual([keyOf('e2')]);
    expect(events().map((e) => e.uid)).toEqual(['u2']);
    expect(JSON.stringify(log.error.mock.calls)).toContain('(unavailable)');
    expect(JSON.stringify(log.error.mock.calls)).not.toMatch(/u1|anna|203\.0/);
    await run([entry()]);
    expect(activity(keyOf('e1')).uid).toBe('u1');
  });

  it('still checks when the known entries cannot be read', async () => {
    await recordSignIn({ uid: 'u2', method: 'loginId', at: minutesAgo(6), ip: '203.0.113.5', userAgent: 'UA' });
    vi.spyOn(db, 'getAll').mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unavailable' }));
    await expect(run([entry()])).rejects.toMatchObject({ code: 'unavailable' });
    expect(events().map((e) => e.uid)).toEqual(['u2']);
  });

  it('records nothing after the deadline', async () => {
    await expect(run([entry()], NOW, Date.now())).rejects.toMatchObject({ code: 'deadline' });
    expect(db.ids(SecurityActivityCollection)).toEqual([]);
  });
});
