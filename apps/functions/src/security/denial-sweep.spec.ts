import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => {
  const fake = await import('./testing/firestore-fake');
  return {
    ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
    getFirestore: () => dbRef.current,
    FieldValue: fake.FakeFieldValue,
    FieldPath: fake.FakeFieldPath,
  };
});

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ HEALTH_DOC_ID: 'health', notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: async () => ({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' }),
}));

// test-setup.ts mocks this module for every spec; the counter docs here are written by the real recorder.
vi.unmock('./denials');

import { checkDenials, DENIAL_COUNTER_LIMIT, isOwnAccountSubject, OBSERVE_MS } from './denial-sweep';
import { countAttempt, COUNTER_LIMITS, readCounters } from './counters';
import { denialCounterId, recordDenial } from './denials';
import type { Denial } from './denials';
import { networkOf } from './network-of';
import { SWEEP_STEPS } from './sweep';
import type { SweepContext } from './sweep-step';

const NOW = new Date('2026-12-18T10:15:00.000Z');
const HEALTH = `${SecurityCountersCollection}/health`;
const minutesAgo = (min: number, from: Date = NOW): Date => new Date(from.getTime() - min * 60_000);

let db: FakeFirestore;
let report: ReturnType<typeof vi.fn>;

const denial = (over: Partial<Denial> = {}): Denial => ({
  label: 'tripList', code: 'not-found', uid: 'u1', ip: '203.0.113.5', impersonated: false, tenantId: 'scs', ...over,
});
const deny = async (n: number, over: Partial<Denial> = {}, at: Date = minutesAgo(5)): Promise<void> => {
  for (let i = 0; i < n; i++) await recordDenial(denial(over), at);
};
const ctx = (now: Date = NOW): SweepContext => ({ now, entries: [], signIns: [], deadline: Date.now() + 30_000, report });
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => ({ ...(db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel), okey: id }));
/** the observe-only time is over */
const observed = (): void => db.seed(HEALTH, { deniedObserveSince: new Date(NOW.getTime() - OBSERVE_MS - 60_000).toISOString() });

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  report = vi.fn();
  log.warn.mockReset();
  log.error.mockReset();
  pushMock.notify.mockReset().mockResolvedValue(true);
  db.seed(`${UserCollection}/u1`, { tenants: ['scs', 'gss'], personKey: 'p1', loginEmail: 'anna@example.ch' });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('checkDenials: the window', () => {
  it('merges the docs of the current and the previous hour updated in the last 60 minutes into one sample', async () => {
    await deny(10, {}, minutesAgo(25)); // 09:50, previous hour
    await deny(10, {}, minutesAgo(5)); // 10:10
    await checkDenials(ctx());
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ type: 'callDenied', uid: 'u1', count: 20, rules: ['notFoundProbe'], score: 50 });
  });

  it('leaves out a doc not updated in the last 60 minutes', async () => {
    await deny(10, {}, minutesAgo(75)); // 09:00
    await deny(19, {}, minutesAgo(5));
    await checkDenials(ctx());
    expect(events()).toEqual([]);
  });

  it('raises a finding once, and again only when its count grows', async () => {
    observed();
    await deny(20);
    await checkDenials(ctx());
    await checkDenials(ctx(minutesAgo(-1)));
    expect(events()).toHaveLength(1);
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    db.tamper(`${SecurityEventCollection}/${events()[0].okey}`, { status: 'handled' });
    await deny(1, {}, minutesAgo(-2));
    await checkDenials(ctx(minutesAgo(-3)));
    expect(events()).toHaveLength(2);
    expect(pushMock.notify).toHaveBeenCalledTimes(2);
  });

  /** `n` anonymous denial docs, one per address, newer than every other denial of the test */
  const floodIps = (n: number): void => {
    for (let i = 0; i < n; i++) {
      db.seed(`${SecurityCountersCollection}/${denialCounterId('ip', `x${i}`, '2026121810')}`, {
        kind: 'callDenied', denyBy: 'ip', ip: `x${i}`, hour: '2026121810', n: { 'not-found': { tripList: 1 } },
        updatedAt: new Date(minutesAgo(1).getTime() + i).toISOString(),
      });
    }
  };

  it('reports a truncated ip group by its own name', async () => {
    floodIps(DENIAL_COUNTER_LIMIT + 1);
    await checkDenials(ctx());
    expect(report).toHaveBeenCalledWith('deniedIp', 'truncated');
    expect(report).not.toHaveBeenCalledWith('deniedUid', 'truncated');
  });

  it('still sees a uid doc when the ip group is truncated', async () => {
    await deny(20, {}, minutesAgo(10)); // older than every flood doc
    floodIps(DENIAL_COUNTER_LIMIT + 1);
    await checkDenials(ctx());
    expect(report).toHaveBeenCalledWith('deniedIp', 'truncated');
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ uid: 'u1', rules: ['notFoundProbe'], count: 20 });
  });

  it('raises the same count again in a later hour (the claim is per hour)', async () => {
    observed();
    await deny(20, {}, minutesAgo(5)); // 10:10
    await checkDenials(ctx());
    expect(events()).toHaveLength(1);
    const later = minutesAgo(-60); // 11:15
    await deny(20, {}, minutesAgo(5, later)); // 11:10, the 10:10 doc is out of the window
    await checkDenials(ctx(later));
    expect(events()).toHaveLength(2);
    expect(events().map((e) => e.count)).toEqual([20, 20]);
    expect(pushMock.notify).toHaveBeenCalledTimes(2);
  });
});

describe('denial docs and the attempt counters of Plan B', () => {
  it('keeps 450 anonymous denial docs out of the ip burst read', async () => {
    const since = minutesAgo(70).toISOString();
    await countAttempt({ kind: 'loginFailed', account: '', known: false, ip: '192.0.2.9', loginName: '' }, minutesAgo(30));
    for (let i = 0; i < COUNTER_LIMITS.ip + 50; i++) {
      await recordDenial(denial({ uid: '', code: 'unauthenticated', ip: `198.51.${i >> 8}.${i & 255}` }), minutesAgo(5));
    }
    const { docs, truncated } = await readCounters('ip', since);
    expect(truncated).toBe(false);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ kind: 'loginFailed', by: 'ip' });
  });
});

describe('checkDenials: observe-only', () => {
  it('raises with severity info, details.observeOnly and no push during the first 14 days', async () => {
    await deny(20);
    await checkDenials(ctx());
    expect(events()[0]).toMatchObject({ severity: 'info', score: 50, details: expect.objectContaining({ observeOnly: 'true' }) });
    expect(pushMock.notify).not.toHaveBeenCalled();
  });

  it('pushes after the 14 days, with the severity of its score', async () => {
    observed();
    await deny(20);
    await checkDenials(ctx());
    expect(events()[0].severity).toBe('low');
    expect(events()[0].details?.['observeOnly']).toBeUndefined();
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
  });

  it('writes deniedObserveSince on the first run and never moves it', async () => {
    db.seed(HEALTH, { sweepAt: 'x' });
    await checkDenials(ctx());
    expect(db.dump(HEALTH)).toMatchObject({ sweepAt: 'x', deniedObserveSince: NOW.toISOString() });
    await checkDenials(ctx(minutesAgo(-60 * 24)));
    expect(db.dump(HEALTH)?.['deniedObserveSince']).toBe(NOW.toISOString());
  });

  it('still raises observe-only one second before the 14 days are over', async () => {
    db.seed(HEALTH, { deniedObserveSince: new Date(NOW.getTime() - OBSERVE_MS + 1000).toISOString() });
    await deny(20);
    await checkDenials(ctx());
    expect(events()[0].severity).toBe('info');
    expect(pushMock.notify).not.toHaveBeenCalled();
  });
});

describe('checkDenials: the event', () => {
  it('names the 10 functions with the most denials and the codes that fired', async () => {
    observed();
    for (let i = 0; i < 12; i++) await deny(i + 1, { label: `fn${String(i).padStart(2, '0')}` }); // fn11 has 12
    await deny(3, { code: 'permission-denied', label: 'a' });
    await deny(3, { code: 'permission-denied', label: 'b' });
    await checkDenials(ctx());
    const details = events()[0].details ?? {};
    expect(details['functions']).toBe('fn11,fn10,fn09,fn08,fn07,fn06,fn05,fn04,fn03,a');
    expect(details['codes']).toBe('permission-denied,not-found');
    expect(events()[0].rules).toEqual(['deniedBurst', 'notFoundProbe']);
  });

  it('gives a uid finding the tenants of its users doc', async () => {
    await deny(20);
    await checkDenials(ctx());
    expect(events()[0]).toMatchObject({ tenants: ['scs', 'gss'], personKey: 'p1', uid: 'u1' });
  });

  it('scores +30 for a uid with a takeover event in the last 24 h', async () => {
    db.seed(`${SecurityEventCollection}/t1`, {
      uid: 'u1', type: 'signInForeign', severity: 'medium', status: 'open', createdAt: zurichStoreDateTime(minutesAgo(60)),
    });
    await deny(3, { code: 'permission-denied', label: 'a' });
    await deny(2, { code: 'permission-denied', label: 'b' });
    await checkDenials(ctx());
    const raised = events().find((e) => e.okey !== 't1');
    expect(raised).toMatchObject({ rules: ['deniedBurst', 'deniedAfterSuspicious'], score: 80 });
  });

  it('treats a failing takeover lookup as not suspicious', async () => {
    const real = db.collection.bind(db);
    vi.spyOn(db, 'collection').mockImplementation((name: string) => {
      if (name === SecurityEventCollection) {
        const col = real(name);
        vi.spyOn(col, 'where').mockImplementation(() => { throw new Error('boom'); });
        return col;
      }
      return real(name);
    });
    await deny(5, { code: 'permission-denied', label: 'a' });
    await deny(1, { code: 'permission-denied', label: 'b' });
    await expect(checkDenials(ctx())).resolves.toBeUndefined();
    vi.restoreAllMocks();
    expect(events()[0]).toMatchObject({ rules: ['deniedBurst'], score: 50 });
  });

  it('adds D6 for an impersonated session', async () => {
    await deny(20, { impersonated: true });
    await checkDenials(ctx());
    expect(events()[0]).toMatchObject({ rules: ['notFoundProbe', 'deniedImpersonated'], score: 70 });
  });

  it('raises one D4 for 1000 unauthenticated calls from rotating addresses of one /64, with the operator tenant', async () => {
    for (let i = 0; i < 1000; i++) {
      await recordDenial(denial({ uid: '', code: 'unauthenticated', ip: `2001:db8:1:2:${i.toString(16)}::1`, label: `fn${i % 3}` }), minutesAgo(5));
    }
    await checkDenials(ctx());
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ rules: ['unauthBurst'], score: 40, count: 1000, uid: '', tenants: ['system'] });
    expect(events()[0].ip).toBe(networkOf('2001:db8:1:2::1')); // the network, not one of the addresses
  });

  it('skips the operator\'s own logins (owner_…), and only them', async () => {
    observed();
    db.seed(`${UserCollection}/owner_bkg`, { tenants: ['bkg'], personKey: 'kaiser', roles: { admin: true } });
    await deny(30, { uid: 'owner_bkg', code: 'permission-denied', label: 'ensureJournalPeerSecret' });
    await deny(30, { uid: 'owner_bkg', code: 'permission-denied', label: 'signJournalPhotos' });
    await deny(25, { uid: 'owner_bkg' });
    await checkDenials(ctx());
    expect(events()).toEqual([]);
    expect(pushMock.notify).not.toHaveBeenCalled();

    await deny(3, { code: 'permission-denied', label: 'a' });
    await deny(2, { code: 'permission-denied', label: 'b' });
    await checkDenials(ctx());
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ uid: 'u1', rules: ['deniedBurst'] });
  });

  it('isOwnAccountSubject: uids with the owner_ prefix only, never a network', () => {
    expect(isOwnAccountSubject({ by: 'uid', subject: 'owner_bka' })).toBe(true);
    expect(isOwnAccountSubject({ by: 'uid', subject: 'u1' })).toBe(false);
    expect(isOwnAccountSubject({ by: 'uid', subject: 'xowner_bka' })).toBe(false);
    expect(isOwnAccountSubject({ by: 'ip', subject: 'owner_bka' })).toBe(false);
  });

  it('raises nothing below the thresholds', async () => {
    await deny(4, { code: 'permission-denied', label: 'a' });
    await deny(19, { code: 'unauthenticated', uid: '' });
    await checkDenials(ctx());
    expect(events()).toEqual([]);
  });
});

describe('SWEEP_STEPS', () => {
  it('runs denials right after bursts, with a 30 s budget', () => {
    const names = SWEEP_STEPS.map((s) => s.name);
    expect(names.indexOf('denials')).toBe(names.indexOf('bursts') + 1);
    expect(SWEEP_STEPS.find((s) => s.name === 'denials')?.budgetMs).toBe(30_000);
  });
});
