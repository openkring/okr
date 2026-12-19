import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BURST_THRESHOLDS } from '@okr/security-event-util';
import { SecurityActivityCollection, SecurityCountersCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel, SecurityEventModel } from '@okr/shared-models';
import { FakeFieldValue, FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: FakeFieldValue,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

const geoMock = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: (ip: string) => geoMock.lookup(ip),
}));

const authMock = vi.hoisted(() => ({ getUsers: vi.fn(), getUser: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => authMock }));

const logMock = vi.hoisted(() => ({ read: vi.fn(), readSuccesses: vi.fn() }));
vi.mock('./auth-log', () => ({
  readPasswordSignIns: (since: Date, opts?: { successesOnly?: boolean }) => (opts?.successesOnly ? logMock.readSuccesses(since) : logMock.read(since)),
}));

const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ HEALTH_DOC_ID: 'health', notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

const signInMock = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('./rejected-rate', () => ({ checkRejectedRate: async () => undefined }));
vi.mock('./baselines', () => ({ checkBaselines: async () => undefined })); // baselines.spec.ts
vi.mock('./audit-heartbeat', () => ({ sendAuditHeartbeat: async () => undefined })); // audit-heartbeat.spec.ts
vi.mock('./operator-accounts', () => ({ checkOperatorAccounts: async () => undefined })); // operator-accounts.spec.ts
vi.mock('./denial-sweep', () => ({ checkDenials: async () => undefined })); // denial-sweep.spec.ts
vi.mock('./sign-in-check', () => ({ checkSignIns: (ctx: SweepContext) => signInMock.check(ctx) }));

import type { AuthLogEntry } from './auth-log';
import { COUNTER_LIMITS, countAttempt } from './counters';
import type { Attempt, CounterDoc } from './counters';
import { groupSamples, MAX_SAMPLES, raisingOrder, runSecuritySweep, SWEEP_STEPS } from './sweep';
import type { SweepContext } from './sweep-step';

const NOW = new Date('2026-12-14T10:15:00.000Z');
const US = { country: 'US', asn: 7922, asnOrg: 'Comcast' };
const GOOGLE = { country: 'US', asn: 396982, asnOrg: 'Google LLC' };
const ACCOUNTS: Record<string, string> = { 'anna@example.ch': 'u1' };
const HEALTH = `${SecurityCountersCollection}/health`;

const minutesAgo = (min: number): Date => new Date(NOW.getTime() - min * 60_000);

let seq = 0;
const entry = (over: Partial<AuthLogEntry> = {}): AuthLogEntry => ({
  id: `e${seq++}`, at: minutesAgo(5).toISOString(), email: 'anna@example.ch', uid: '', ip: '203.0.113.5', userAgent: 'UA', outcome: 'failed', proxied: false, ...over,
});
const entries = (n: number, over: (i: number) => Partial<AuthLogEntry> = () => ({})): AuthLogEntry[] =>
  Array.from({ length: n }, (_, i) => entry(over(i)));
const logReturns = (list: AuthLogEntry[], truncated = false): void => void logMock.read.mockResolvedValue({ entries: list, truncated });

const count = async (n: number, over: Partial<Attempt> = {}, at: Date = minutesAgo(5)): Promise<void> => {
  for (let i = 0; i < n; i++) {
    await countAttempt({ kind: 'loginFailed', account: 'u1', known: true, ip: '', loginName: 'anna', ...over }, at);
  }
};

let db: FakeFirestore;
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => ({ ...(db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel), okey: id }));
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);

const builtInSteps = [...SWEEP_STEPS];
beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  log.warn.mockReset();
  log.error.mockReset();
  geoMock.lookup.mockReset().mockResolvedValue(US);
  pushMock.notify.mockReset().mockResolvedValue(true);
  signInMock.check.mockReset().mockResolvedValue(undefined);
  logReturns([]);
  logMock.readSuccesses.mockReset().mockResolvedValue({ entries: [], truncated: false });
  authMock.getUser.mockReset().mockResolvedValue({ metadata: { creationTime: 'Tue, 01 Dec 2026 00:00:00 GMT' } });
  authMock.getUsers.mockReset().mockImplementation(async (ids: { email: string }[]) => ({
    users: ids.filter((i) => ACCOUNTS[i.email]).map((i) => ({ uid: ACCOUNTS[i.email], email: i.email })),
    notFound: ids.filter((i) => !ACCOUNTS[i.email]),
  }));
  db.seed(`${UserCollection}/u1`, { tenants: ['scs', 'gss'], personKey: 'p1', loginEmail: 'anna@example.ch' });
});
afterEach(() => {
  SWEEP_STEPS.splice(0, SWEEP_STEPS.length, ...builtInSteps);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('runSecuritySweep: findings', () => {
  it('raises one loginFailedBurst with count 12 for 12 failures of one account', async () => {
    logReturns(entries(12));
    await runSecuritySweep(NOW);
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ type: 'loginFailedBurst', count: 12, score: 60, rules: ['failBurst'], status: 'open' });
    expect(activities()).toEqual([expect.objectContaining({
      type: 'loginFailed', uid: 'u1', tenants: ['scs', 'gss'], functionName: 'securitySweep', details: expect.objectContaining({ count: '12' }),
    })]);
    expect(events()[0].activityKeys).toEqual(db.ids(SecurityActivityCollection));
  });

  it('ignores successful and other entries', async () => {
    logReturns([...entries(9), ...entries(5, () => ({ outcome: 'ok', uid: 'u1' })), ...entries(5, () => ({ outcome: 'other' }))]);
    await runSecuritySweep(NOW);
    expect(events()).toEqual([]);
  });

  it('does not raise a finding again without new attempts', async () => {
    logReturns(entries(12));
    await runSecuritySweep(NOW);
    db.tamper(`${SecurityEventCollection}/${events()[0].okey}`, { status: 'handled' });
    await runSecuritySweep(minutesAgo(-10));
    expect(events()).toHaveLength(1);
    expect(activities()).toHaveLength(1);
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
  });

  it('raises the count when new attempts arrive', async () => {
    logReturns(entries(12));
    await runSecuritySweep(NOW);
    logReturns(entries(15));
    await runSecuritySweep(NOW);
    expect(events()).toHaveLength(1);
    expect(events()[0].count).toBe(15);
  });

  it('files the event under the hour of the last attempt', async () => {
    logReturns(entries(12, () => ({ at: '2026-12-14T09:58:00.000Z' })));
    await runSecuritySweep(NOW);
    expect(events()[0].dedupeKey).toBe('u1|loginFailedBurst|2026121409');
    expect(activities()[0].at).toBe('2026-12-14T09:58:00.000Z');
  });

  it('a known account gives the event its uid, person and tenants, an unknown one tenants system', async () => {
    logReturns([...entries(12), ...entries(11, () => ({ email: 'nobody@example.ch' }))]);
    await runSecuritySweep(NOW);
    const known = events().find((e) => e.uid === 'u1');
    const unknown = events().find((e) => e.uid === '');
    expect(events()).toHaveLength(2);
    expect(known).toMatchObject({ personKey: 'p1', tenants: ['scs', 'gss'], loginName: 'anna@example.ch', count: 12 });
    expect(unknown).toMatchObject({ personKey: '', tenants: ['system'], loginName: 'nobody@example.ch', count: 11 });
  });

  it('an account finding carries the ip and geo of its newest attempt that has an ip', async () => {
    logReturns([
      ...entries(10, () => ({ at: minutesAgo(8).toISOString(), ip: '198.51.100.1' })),
      entry({ at: minutesAgo(4).toISOString(), ip: '198.51.100.2' }),
      entry({ at: minutesAgo(2).toISOString(), ip: '' }),
    ]);
    await runSecuritySweep(NOW);
    expect(events()[0]).toMatchObject({ count: 12, ip: '198.51.100.2', ...US });
  });

  it('an ip finding carries ip and geo, but no uid and no login name', async () => {
    logReturns(entries(32, (i) => ({ email: `name${i % 4}@example.ch` })));
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({
      type: 'loginFailedBurst', count: 32, ip: '203.0.113.5', ...US, uid: '', loginName: '', tenants: ['system'],
    })]);
  });

  it('hands the stored event to the push', async () => {
    logReturns(entries(12));
    await runSecuritySweep(NOW);
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    expect(pushMock.notify.mock.calls[0][0]).toEqual(events()[0]);
  });

  it('a failed finding is released and does not stop the others', async () => {
    db.seed(`${UserCollection}/u2`, { tenants: ['scs'], personKey: 'p2' });
    await count(12);
    await count(12, { account: 'u2', loginName: 'beat' });
    const collection = db.collection.bind(db);
    const spy = vi.spyOn(db, 'collection').mockImplementation((path) => {
      const ref = collection(path);
      if (path === UserCollection) {
        const doc = ref.doc.bind(ref);
        ref.doc = (id) => {
          if (id === 'u1') throw Object.assign(new Error('u1 anna'), { code: 'unavailable' });
          return doc(id);
        };
      }
      return ref;
    });
    await runSecuritySweep(NOW);
    expect(events().map((e) => e.uid)).toEqual(['u2']);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('bursts: unavailable');
    spy.mockRestore();
    await runSecuritySweep(NOW);
    expect(events().map((e) => e.uid).sort()).toEqual(['u1', 'u2']);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('');
  });
});

describe('runSecuritySweep: time budget', () => {
  const pushed = (): string[] => pushMock.notify.mock.calls.map(([e]) => e.uid || e.loginName || e.ip);
  /** two accounts with a uid, one ip, two unknown accounts; the rules return them in another order */
  const seedFindings = async (): Promise<void> => {
    await count(12, { account: 'scs:aaa', known: false, loginName: 'aaa' });
    await count(12, { account: 'scs:zoe', known: false, loginName: 'zoe' });
    await count(12, { account: 'u2', loginName: 'beat' });
    await count(12);
    await count(31, { account: '', known: false, ip: '203.0.113.5', loginName: '' });
  };
  /** every push takes `ms` of wall-clock time */
  const pushTakes = (ms: number): void => void pushMock.notify.mockImplementation(async () => {
    vi.setSystemTime(Date.now() + ms);
    return true;
  });

  it('takes turns between accounts with a uid, ips and unknown accounts', async () => {
    await seedFindings();
    await runSecuritySweep(NOW);
    expect(pushed()).toEqual(['u1', '203.0.113.5', 'aaa', 'u2', 'zoe']);
  });

  it('claims nothing after the deadline, still runs the next step and writes health; the next run raises the rest', async () => {
    await seedFindings();
    const next = vi.fn().mockResolvedValue(undefined);
    SWEEP_STEPS.push({ name: 'next', run: next });
    pushTakes(40_000); // the second push ends at 80 s, past the 75 s
    await runSecuritySweep(NOW);
    expect(pushed()).toEqual(['u1', '203.0.113.5']);
    expect(db.ids(SecurityCountersCollection).filter((id) => id.startsWith('raised_'))).toHaveLength(2);
    expect(next).toHaveBeenCalledExactlyOnceWith({ now: NOW, entries: [], signIns: [], deadline: NOW.getTime() + 75_000, report: expect.any(Function) });
    expect(db.dump(HEALTH)).toEqual({ sweepAt: NOW.toISOString(), sweepError: 'bursts: deadline' });

    pushTakes(0);
    await runSecuritySweep(NOW);
    expect(pushed()).toEqual(['u1', '203.0.113.5', 'u2', 'aaa', 'zoe']);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('');
  });

  it('checks the sign-ins first, with 25 s of their own, and leaves the bursts their time', async () => {
    expect(SWEEP_STEPS.find((s) => s.name === 'baselines')?.budgetMs).toBe(30_000);
    expect(SWEEP_STEPS.map((s) => s.name)).toEqual(['heartbeat', 'operators', 'signIns', 'rejectedRate', 'baselines', 'bursts', 'denials']);
    const list = entries(12);
    logReturns(list);
    signInMock.check.mockImplementation(async () => {
      vi.setSystemTime(NOW.getTime() + 25_000);
      throw Object.assign(new Error('x'), { code: 'deadline' });
    });
    await runSecuritySweep(NOW);
    expect(signInMock.check).toHaveBeenCalledExactlyOnceWith({ now: NOW, entries: list, signIns: [], deadline: NOW.getTime() + 25_000, report: expect.any(Function) });
    expect(pushed()).toEqual(['u1']);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('signIns: deadline');
  });

  it("a step's own budget starts with the step and never outlasts the run", async () => {
    const late = vi.fn().mockResolvedValue(undefined);
    const last = vi.fn().mockResolvedValue(undefined);
    SWEEP_STEPS.splice(0, SWEEP_STEPS.length,
      { name: 'first', run: async () => { vi.setSystemTime(NOW.getTime() + 40_000); } },
      { name: 'late', run: async (ctx) => { await late(ctx.deadline); vi.setSystemTime(NOW.getTime() + 60_000); }, budgetMs: 25_000 },
      { name: 'last', run: async (ctx) => last(ctx.deadline), budgetMs: 25_000 });
    await runSecuritySweep(NOW);
    expect(late).toHaveBeenCalledWith(NOW.getTime() + 65_000);
    expect(last).toHaveBeenCalledWith(NOW.getTime() + 75_000);
  });

  it('reports the deadline rather than another failure', async () => {
    await seedFindings();
    pushMock.notify.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 40_000);
      throw Object.assign(new Error('x'), { code: 'unavailable' });
    });
    await runSecuritySweep(NOW);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('bursts: deadline');
  });

  const ipFindings = async (from: number, to: number, attempts: number): Promise<void> => {
    for (let i = from; i < to; i++) await count(attempts, { account: '', known: false, ip: `203.0.113.${i}`, loginName: '' });
  };

  it('growing and new ip findings do not keep a new account finding from its turn', async () => {
    await ipFindings(0, 10, 31);
    await runSecuritySweep(NOW);
    pushMock.notify.mockClear();
    await ipFindings(0, 10, 5);
    await ipFindings(10, 20, 31);
    await count(12);
    pushTakes(80_000); // a budget for one finding
    await runSecuritySweep(NOW);
    expect(pushed()).toEqual(['u1']);
  });

  it('findings that were raised before cause no deadline error', async () => {
    await seedFindings();
    await runSecuritySweep(NOW);
    pushMock.notify.mockClear();
    await count(12, { account: 'u3', loginName: 'carl' });
    pushTakes(80_000); // u3 uses up the budget, the five others need no turn
    await runSecuritySweep(NOW);
    expect(pushed()).toEqual(['u3']);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('');
  });

  it('raises the findings when the claims cannot be read, and reports it', async () => {
    await seedFindings();
    vi.spyOn(db, 'getAll').mockRejectedValue(Object.assign(new Error('secret text'), { code: 'unavailable' }));
    await runSecuritySweep(NOW);
    expect(pushed()).toHaveLength(5);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('bursts: unavailable');
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('(unavailable)'));
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('secret text');
  });

  it('does not fail when the last finding ends after the deadline', async () => {
    await count(12);
    pushTakes(80_000);
    await runSecuritySweep(NOW);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('');
  });
});

describe('groupSamples', () => {
  const minutes = (n: number, attempts: number): Record<string, number> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i).padStart(2, '0'), attempts]));
  const doc = (subject: string, m: Record<string, number>): CounterDoc =>
    ({ kind: 'loginFailed', by: 'ip', subject, loginName: '', hour: '2026121410', m, unknownNames: [], updatedAt: '' }) as unknown as CounterDoc;
  const since = Date.parse('2026-12-14T10:00:00.000Z');

  it('makes one sample per attempt', () => {
    expect(groupSamples([doc('a', { '01': 2 }), doc('b', { '02': 1 })], since)).toMatchObject({ samples: [{ ip: 'a' }, { ip: 'a' }, { ip: 'b' }], shortened: false });
  });

  it('puts the unknown names of an ip doc on its first attempts', () => {
    const { samples } = groupSamples([{ ...doc('a', { '01': 1, '09': 2 }), unknownNames: ['n1', 'n2'] }], since);
    expect(samples.map((s) => [s.at.slice(14, 16), s.account])).toEqual([['01', 'n1'], ['09', 'n2'], ['09', '']]);
  });

  it('gives every doc the same share when there are too many, and keeps its newest', () => {
    const docs = [...Array.from({ length: 400 }, (_, i) => doc(`ip${i}`, minutes(60, 1000))), doc('quiet', { '01': 31 })];
    const { samples, shortened } = groupSamples(docs, since);
    expect(shortened).toBe(true);
    const of = (ip: string) => samples.filter((s) => s.ip === ip);
    const share = Math.floor(MAX_SAMPLES / 401);
    expect([of('ip0').length, of('ip399').length, of('quiet').length]).toEqual([share, share, 31]);
    expect(new Set(of('ip399').map((s) => s.at))).toEqual(new Set(['2026-12-14T10:59:00.000Z']));
  });

  it('a share keeps enough attempts for every rule that uses the group', () => {
    const { failByAccount, failByIp, enumNames, resetByAccount } = BURST_THRESHOLDS;
    const needed = { known: Math.max(failByAccount, resetByAccount), unknown: Math.max(failByAccount, resetByAccount), ip: Math.max(failByIp, enumNames) };
    for (const group of ['known', 'ip', 'unknown'] as const) {
      expect(Math.floor(MAX_SAMPLES / COUNTER_LIMITS[group])).toBeGreaterThanOrEqual(needed[group]);
    }
  });

  it('keeps the unknown names of a shortened ip doc', () => {
    const names = Array.from({ length: 25 }, (_, i) => `h${i}`);
    const flood = Array.from({ length: 399 }, (_, i) => doc(`ip${i}`, minutes(60, 1000)));
    const { samples } = groupSamples([...flood, { ...doc('enum', minutes(60, 1000)), unknownNames: names }], since);
    expect(new Set(samples.filter((s) => s.ip === 'enum' && s.account).map((s) => s.account))).toEqual(new Set(names));
  });
});

describe('raisingOrder', () => {
  type Item = Parameters<typeof raisingOrder>[0][number] & { id: string };
  const item = (id: string, group: Item['group'], claimed?: number): Item => ({ id, group, count: 20, claimed });
  const order = (items: Item[]): string[] => raisingOrder(items).map((i) => i.id);

  it('takes turns: account with a uid, ip, unknown account, keeping the given order in a group', () => {
    expect(order([
      item('x1', 'unknown'), item('i1', 'ip'), item('i2', 'ip'), item('i3', 'ip'), item('u1', 'uid'), item('u2', 'uid'),
    ])).toEqual(['u1', 'i1', 'x1', 'u2', 'i2', 'i3']);
  });

  it('puts every new finding before the ones claimed with a lower count', () => {
    expect(order([
      item('u-again', 'uid', 10), item('i-again', 'ip', 19), item('i-new1', 'ip'), item('i-new2', 'ip'), item('x-new', 'unknown'),
    ])).toEqual(['i-new1', 'x-new', 'i-new2', 'u-again', 'i-again']);
  });

  it('drops what is claimed with the same or a higher count', () => {
    expect(order([item('same', 'uid', 20), item('higher', 'ip', 21), item('lower', 'ip', 19)])).toEqual(['lower']);
    expect(order([])).toEqual([]);
  });
});

describe('runSecuritySweep: our own server address', () => {
  const proxied = (): AuthLogEntry[] => entries(32, (i) => ({ email: `name${i % 4}@example.ch`, proxied: true }));

  it.each([['AS 396982', GOOGLE], ['AS 15169', { ...GOOGLE, asn: 15169 }], ['an unknown AS', { country: '', asn: 0, asnOrg: '' }]])(
    'does not count our own server address by ip when our login counted the same account (%s)', async (_name, geo) => {
      geoMock.lookup.mockResolvedValue(geo);
      logReturns(entries(32, () => ({ proxied: true })));
      await count(32);
      await runSecuritySweep(NOW);
      expect(events()).toEqual([expect.objectContaining({ uid: 'u1', ip: '' })]);
    });

  it.each([['AS 396982', GOOGLE], ['an unknown AS', { country: '', asn: 0, asnOrg: '' }]])(
    'counts a proxied entry by ip when our login did not count it: the flag is the caller\'s (%s)', async (_name, geo) => {
      geoMock.lookup.mockResolvedValue(geo);
      logReturns(proxied());
      await runSecuritySweep(NOW);
      expect(events()).toEqual([expect.objectContaining({ ip: '203.0.113.5', count: 32 })]);
    });

  it('lets one count of our login excuse one log entry only', async () => {
    geoMock.lookup.mockResolvedValue(GOOGLE);
    logReturns(entries(32, () => ({ proxied: true })));
    await count(1);
    await runSecuritySweep(NOW);
    expect(events()).toContainEqual(expect.objectContaining({ ip: '203.0.113.5', count: 31 }));
  });

  it('counts by ip when our login counted the account only in another minute', async () => {
    geoMock.lookup.mockResolvedValue(GOOGLE);
    logReturns(entries(32, () => ({ proxied: true })));
    await count(32, {}, minutesAgo(20));
    await runSecuritySweep(NOW);
    expect(events()).toContainEqual(expect.objectContaining({ ip: '203.0.113.5' }));
  });

  it('counts a proxied entry from another network by ip', async () => {
    logReturns(proxied());
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ ip: '203.0.113.5', count: 32 })]);
  });

  it('counts a direct entry from a Google address by ip', async () => {
    geoMock.lookup.mockResolvedValue(GOOGLE);
    logReturns(proxied().map((e) => ({ ...e, proxied: false })));
    await runSecuritySweep(NOW);
    expect(events()).toHaveLength(1);
  });

  it('does not count a proxied failure twice when the callable counted it too', async () => {
    geoMock.lookup.mockResolvedValue(GOOGLE);
    logReturns(entries(12, () => ({ proxied: true })));
    await count(12);
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ uid: 'u1', count: 12, ip: '' })]);
  });
});

describe('runSecuritySweep: counters', () => {
  it('counts only the minutes of the last 70 minutes', async () => {
    await count(6, {}, new Date('2026-12-14T09:04:00.000Z'));
    await count(6, {}, new Date('2026-12-14T09:05:00.000Z'));
    await count(4, {}, new Date('2026-12-14T09:06:00.000Z'));
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ count: 10 })]);
    expect(logMock.read).toHaveBeenCalledWith(new Date('2026-12-14T09:05:00.000Z'));
  });

  it('takes at most 1000 attempts per minute', async () => {
    await count(1);
    const id = db.ids(SecurityCountersCollection)[0];
    db.tamper(`${SecurityCountersCollection}/${id}`, { m: { '10': 5_000_000 } });
    await runSecuritySweep(NOW);
    expect(events()[0].count).toBe(1000);
  });

  it('adds the failures of one IPv6 /64 from the log and the counters up', async () => {
    logReturns(entries(16, (i) => ({ email: `name${i % 4}@example.ch`, ip: `2001:db8:1:2::${i + 1}` })));
    for (let i = 0; i < 16; i++) await count(1, { account: '', known: false, ip: `2001:db8:1:2:${i + 1}::`, loginName: '' });
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ type: 'loginFailedBurst', count: 32, ip: '2001:db8:1:2::', ...US })]);
    expect(geoMock.lookup).toHaveBeenCalledWith('2001:db8:1:2::');
  });

  describe('when there are more than can be read', () => {
    const flood = (n: number): void => {
      for (let i = 0; i < n; i++) {
        db.seed(`${SecurityCountersCollection}/n${i}`, {
          kind: 'loginFailed', by: 'account', known: false, subject: `scs:n${i}`, loginName: `n${i}`, hour: '2026121410', m: { '14': 1 }, updatedAt: NOW.toISOString(),
        });
      }
    };

    it('still raises the finding of a member, and reports it', async () => {
      await count(12);
      flood(COUNTER_LIMITS.unknown + 1);
      await runSecuritySweep(NOW);
      expect(events()).toEqual([expect.objectContaining({ uid: 'u1', count: 12 })]);
      expect(db.dump(HEALTH)).toEqual({ sweepAt: NOW.toISOString(), sweepError: 'countersUnknown: truncated', truncatedAt: NOW.toISOString() });
    });

    it('60 flooding accounts do not hide a quieter, older one; nothing was lost, so it is no truncation', async () => {
      await count(11, {}, minutesAgo(50));
      const m = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [String(i).padStart(2, '0'), 1000]));
      for (let i = 0; i < 60; i++) {
        db.seed(`${SecurityCountersCollection}/f${i}`, {
          kind: 'loginFailed', by: 'account', known: true, subject: `f${i}`, loginName: '', hour: '2026121410', m, updatedAt: NOW.toISOString(),
        });
      }
      await runSecuritySweep(NOW);
      expect(events().find((e) => e.uid === 'u1')).toMatchObject({ type: 'loginFailedBurst', count: 11 });
      expect(db.dump(HEALTH)?.['sweepError']).toBe('countersKnown: shortened');
      expect(db.dump(HEALTH)).not.toHaveProperty('truncatedAt');
    });

    it('reports nothing at the limit', async () => {
      flood(COUNTER_LIMITS.unknown);
      await runSecuritySweep(NOW);
      expect(db.dump(HEALTH)?.['sweepError']).toBe('');
    });

    it('a group that cannot be read does not stop the others', async () => {
      await count(12);
      const collection = db.collection.bind(db);
      vi.spyOn(db, 'collection').mockImplementation((path) => {
        const ref = collection(path);
        const where = ref.where.bind(ref);
        ref.where = (field, op, value) => {
          if (path === SecurityCountersCollection && value === 'ip') throw Object.assign(new Error('x'), { code: 9 });
          return where(field, op, value);
        };
        return ref;
      });
      await runSecuritySweep(NOW);
      expect(events()).toHaveLength(1);
      expect(db.dump(HEALTH)?.['sweepError']).toBe('bursts: 9');
    });
  });

  it('reports many unknown names of one ip as enumeration', async () => {
    for (let i = 0; i < 22; i++) await count(1, { account: `scs:name${i}`, known: false, ip: '203.0.113.5', loginName: `name${i}` });
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ type: 'enumeration', count: 22, ip: '203.0.113.5', loginName: '', tenants: ['system'] })]);
    expect(activities()[0].type).toBe('loginFailed');
  });

  it('never reports a name hash of the ip docs as an account', async () => {
    for (let i = 0; i < 12; i++) await count(1, { account: 'scs:carl', known: false, ip: `203.0.113.${i}`, loginName: 'carl' });
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ type: 'loginFailedBurst', loginName: 'carl', uid: '', tenants: ['system'], count: 12 })]);
  });

  it('keeps the login name of an account when another of its docs has none', async () => {
    db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1' });
    for (const account of ['u1', 'u2', 'u3']) {
      await count(12, { account });
      await count(1, { account, kind: 'resetRequested', loginName: '' });
      await count(1, { account, loginName: '' }, minutesAgo(20));
    }
    await runSecuritySweep(NOW);
    expect(events().map((e) => e.loginName)).toEqual(['anna', 'anna', 'anna']);
  });

  it('raises a resetBurst, with the attempted address when no login name was stored', async () => {
    await count(6, { kind: 'resetRequested', account: 'nobody@example.ch', known: false, loginName: '' });
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ type: 'resetBurst', count: 6, loginName: 'nobody@example.ch', tenants: ['system'] })]);
    expect(activities()[0].type).toBe('resetRequested');
  });
});

describe('runSecuritySweep: accounts that could not be checked', () => {
  const manyNames = (n: number): AuthLogEntry[] => entries(n, (i) => ({ email: `name${i}@example.ch` }));

  it('treats unchecked emails as no unknown names when the lookup fails, and goes on', async () => {
    authMock.getUsers.mockRejectedValue(Object.assign(new Error('for anna@example.ch'), { code: 'auth/internal-error' }));
    logReturns([...manyNames(22), ...entries(12, () => ({ ip: '' }))]);
    await runSecuritySweep(NOW);
    expect(events()).toEqual([expect.objectContaining({ type: 'loginFailedBurst', uid: '', loginName: 'anna@example.ch', tenants: ['system'], count: 12 })]);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('bursts: auth/internal-error');
    expect(JSON.stringify([log.warn.mock.calls, log.error.mock.calls])).toContain('auth/internal-error');
  });

  it('looks up at most 500 emails, 100 per call', async () => {
    logReturns(entries(530, (i) => ({ email: `name${i}@example.ch`, ip: i < 500 ? '' : '203.0.113.9' })));
    await runSecuritySweep(NOW);
    expect(authMock.getUsers.mock.calls.map(([ids]) => ids.length)).toEqual([100, 100, 100, 100, 100]);
    expect(events().filter((e) => e.type === 'enumeration')).toEqual([]);
  });

  it('keeps an address the SDK refuses out of the lookup', async () => {
    logReturns([...entries(12), entry({ email: '"a@b"@example.ch' })]);
    await runSecuritySweep(NOW);
    expect(authMock.getUsers).toHaveBeenCalledExactlyOnceWith([{ email: 'anna@example.ch' }]);
  });
});

describe('runSecuritySweep: health', () => {
  it('evaluates the counters when the log read fails', async () => {
    logMock.read.mockRejectedValue(Object.assign(new Error('auth-log: Cloud Logging answered 403'), { code: 403 }));
    await count(12);
    let seen: AuthLogEntry[] | undefined;
    SWEEP_STEPS.push({ name: 'probe', run: async (ctx) => { seen = ctx.entries; } });
    await runSecuritySweep(NOW);
    expect(events()).toHaveLength(1);
    expect(seen).toEqual([]);
    expect(db.dump(HEALTH)).toEqual({ sweepAt: NOW.toISOString(), sweepError: 'authLog: 403' });
  });

  it('clears sweepError when everything worked and keeps the other health fields', async () => {
    db.seed(HEALTH, { sweepError: 'bursts: 14', pushFailedAt: 'x' });
    await runSecuritySweep(NOW);
    expect(db.dump(HEALTH)).toEqual({ sweepAt: NOW.toISOString(), sweepError: '', pushFailedAt: 'x' });
  });

  it('writes health.sweepAt even when every step fails', async () => {
    logMock.read.mockRejectedValue(new Error('secret text'));
    const second = vi.fn().mockRejectedValue(Object.assign(new Error('secret text'), { code: 14 }));
    SWEEP_STEPS.splice(0, SWEEP_STEPS.length, { name: 'one', run: async () => { throw new TypeError('secret text'); } }, { name: 'two', run: second });
    await runSecuritySweep(NOW);
    expect(second).toHaveBeenCalledTimes(1);
    expect(db.dump(HEALTH)).toEqual({ sweepAt: NOW.toISOString(), sweepError: 'authLog: Error; one: TypeError; two: 14' });
  });

  it('does not throw when health cannot be written', async () => {
    SWEEP_STEPS.splice(0, SWEEP_STEPS.length);
    vi.spyOn(db, 'collection').mockImplementation(() => { throw new Error('down'); });
    await expect(runSecuritySweep(NOW)).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it('warns about truncated log reads and notes each in health', async () => {
    logReturns([], true);
    await runSecuritySweep(NOW);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('truncated'));
    expect(db.dump(HEALTH)?.['sweepError']).toBe('authLog: truncated');
    logMock.readSuccesses.mockResolvedValue({ entries: [], truncated: true });
    await runSecuritySweep(NOW);
    expect(log.warn).toHaveBeenCalledTimes(3);
    expect(db.dump(HEALTH)?.['sweepError']).toBe('authLog: truncated; signInLog: truncated');
  });

  it.each(['authLog', 'signInLog', 'a step'])('notes the time of a truncated read (%s), and keeps it when the next run reads all', async (what) => {
    if (what === 'authLog') logReturns([], true);
    if (what === 'signInLog') logMock.readSuccesses.mockResolvedValue({ entries: [], truncated: true });
    if (what === 'a step') signInMock.check.mockImplementationOnce(async (ctx: SweepContext) => ctx.report('signInActivities', 'truncated'));
    await runSecuritySweep(NOW);
    expect(db.dump(HEALTH)?.['truncatedAt']).toBe(NOW.toISOString());
    logReturns([]);
    logMock.readSuccesses.mockResolvedValue({ entries: [], truncated: false });
    await runSecuritySweep(minutesAgo(-10));
    expect(db.dump(HEALTH)).toEqual({ sweepAt: minutesAgo(-10).toISOString(), sweepError: '', truncatedAt: NOW.toISOString() });
  });

  it('hands the successes to the steps, also when the general read fails', async () => {
    const ok = entry({ outcome: 'ok', uid: 'u1' });
    logMock.read.mockRejectedValue(Object.assign(new Error('x'), { code: 403 }));
    logMock.readSuccesses.mockResolvedValue({ entries: [ok], truncated: false });
    await runSecuritySweep(NOW);
    expect(signInMock.check).toHaveBeenCalledWith(expect.objectContaining({ entries: [], signIns: [ok] }));
    expect(logMock.readSuccesses).toHaveBeenCalledWith(minutesAgo(70));
    expect(db.dump(HEALTH)?.['sweepError']).toBe('authLog: 403');
  });

  it('a failed read of the successes does not affect the bursts', async () => {
    logReturns(entries(12));
    logMock.readSuccesses.mockRejectedValue(Object.assign(new Error('x'), { code: 500 }));
    await runSecuritySweep(NOW);
    expect(events()).toHaveLength(1);
    expect(signInMock.check).toHaveBeenCalledWith(expect.objectContaining({ signIns: [] }));
    expect(db.dump(HEALTH)?.['sweepError']).toBe('signInLog: 500');
  });

  it('reads both logs in parallel', async () => {
    let release!: () => void;
    logMock.read.mockImplementation(() => new Promise((done) => { release = () => done({ entries: [], truncated: false }); }));
    const running = runSecuritySweep(NOW);
    expect(logMock.readSuccesses).toHaveBeenCalledTimes(1);
    release();
    await running;
  });

  it('logs no email, login name, uid or ip', async () => {
    authMock.getUsers.mockRejectedValue(new Error('anna@example.ch'));
    vi.spyOn(db, 'runTransaction').mockRejectedValue(new Error('users/u1 203.0.113.5'));
    logReturns(entries(12), true);
    await runSecuritySweep(NOW);
    const logged = JSON.stringify([log.warn.mock.calls, log.error.mock.calls]);
    expect(log.error).toHaveBeenCalled();
    expect(logged).not.toMatch(/anna|u1|203\.0/);
  });
});
