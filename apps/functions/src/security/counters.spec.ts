import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection } from '@okr/shared-models';
import { FakeFieldValue, FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: FakeFieldValue,
}));
vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { claimFinding, countAttempt, counterId, hash16, lastAttemptAt, readCounters, releaseFinding } from './counters';
import type { Attempt } from './counters';

const NOW = new Date('2026-12-17T08:05:30.000Z');
const HOUR = '2026121708';
const DAY = 24 * 60 * 60 * 1000;

let db: FakeFirestore;
beforeEach(() => { db = new FakeFirestore(); dbRef.current = db; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const attempt = (over: Partial<Attempt> = {}): Attempt => ({
  kind: 'loginFailed', account: 'uid-1234', known: true, ip: '203.0.113.7', tenants: ['scs'], loginName: 'anna', ...over,
});
const accountId = (account = 'uid-1234', hour = HOUR) => counterId('loginFailed', 'account', account, hour);
const ipId = (ip = '203.0.113.7', hour = HOUR) => counterId('loginFailed', 'ip', ip, hour);

describe('countAttempt', () => {
  it('writes one account and one ip doc per attempt', async () => {
    await countAttempt(attempt(), NOW);
    expect(db.ids(SecurityCountersCollection)).toEqual([accountId(), ipId()].sort());
    expect(db.dump(`${SecurityCountersCollection}/${accountId()}`)).toMatchObject({
      kind: 'loginFailed', by: 'account', subject: 'uid-1234', known: true, tenants: ['scs'], loginName: 'anna',
      hour: HOUR, m: { '05': 1 }, updatedAt: '2026-12-17T08:05:30.000Z',
    });
    expect(db.dump(`${SecurityCountersCollection}/${ipId()}`)).toMatchObject({ by: 'ip', subject: '203.0.113.7', hour: HOUR, m: { '05': 1 } });
  });

  it('adds attempts of one minute into m[MM]', async () => {
    await countAttempt(attempt(), NOW);
    await countAttempt(attempt(), new Date('2026-12-17T08:05:59.000Z'));
    await countAttempt(attempt(), new Date('2026-12-17T08:07:00.000Z'));
    expect(db.dump(`${SecurityCountersCollection}/${accountId()}`)?.['m']).toEqual({ '05': 2, '07': 1 });
  });

  it('merges the tenants of one ip over attempts', async () => {
    await countAttempt(attempt({ tenants: ['scs'] }), NOW);
    await countAttempt(attempt({ account: 'uid-9', tenants: ['kring'] }), NOW);
    expect(db.dump(`${SecurityCountersCollection}/${ipId()}`)?.['tenants']).toEqual(['scs', 'kring']);
  });

  it('no id contains the uid, the name or the ip', async () => {
    await countAttempt(attempt({ account: 'scs:anna', known: false, loginName: 'anna' }), NOW);
    for (const id of db.ids(SecurityCountersCollection)) {
      for (const secret of ['scs', 'anna', '203', '0.113', '113']) expect(id).not.toContain(secret);
      expect(id).toMatch(/^loginFailed_(account|ip)_[0-9a-f]{16}_2026121708$/);
    }
  });

  it('an unknown name adds its hash to the ip doc, a known one does not', async () => {
    await countAttempt(attempt({ account: 'scs:anna', known: false, loginName: 'anna' }), NOW);
    await countAttempt(attempt({ account: 'scs:berta', known: false, loginName: 'berta' }), NOW);
    await countAttempt(attempt({ account: 'scs:anna', known: false, loginName: 'anna' }), NOW);
    expect(db.dump(`${SecurityCountersCollection}/${ipId()}`)).toMatchObject({ unknownNames: [hash16('anna'), hash16('berta')], loginName: '' });
    db = new FakeFirestore(); dbRef.current = db;
    await countAttempt(attempt(), NOW);
    expect(db.dump(`${SecurityCountersCollection}/${ipId()}`)?.['unknownNames'] ?? []).toEqual([]);
  });

  it('expireAt is 7 days after the attempt', async () => {
    await countAttempt(attempt(), NOW);
    const expireAt = db.dump(`${SecurityCountersCollection}/${accountId()}`)?.['expireAt'] as { toMillis(): number };
    expect(expireAt.toMillis()).toBe(NOW.getTime() + 7 * DAY);
  });

  it('skips the account doc without an account and the ip doc for an unknown ip', async () => {
    await countAttempt(attempt({ account: '' }), NOW);
    expect(db.ids(SecurityCountersCollection)).toEqual([ipId()]);
    await countAttempt(attempt({ ip: 'unknown' }), NOW);
    expect(db.ids(SecurityCountersCollection)).toEqual([accountId(), ipId()].sort());
  });

  it('resolves when Firestore rejects', async () => {
    dbRef.current = { collection: () => ({ doc: () => ({ set: () => Promise.reject(new Error('boom')) }) }) };
    await expect(countAttempt(attempt(), NOW)).resolves.toBeUndefined();
  });

  it('resolves when getFirestore throws', async () => {
    dbRef.current = undefined;
    await expect(countAttempt(attempt(), NOW)).resolves.toBeUndefined();
  });

  it('resolves after 1 s when Firestore hangs', async () => {
    vi.useFakeTimers();
    dbRef.current = { collection: () => ({ doc: () => ({ set: () => new Promise(() => undefined) }) }) };
    let done = false;
    const p = countAttempt(attempt(), NOW).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });
});

describe('readCounters', () => {
  it('returns attempt counters updated since, and nothing else', async () => {
    await countAttempt(attempt(), new Date('2026-12-17T06:00:00.000Z'));
    await countAttempt(attempt({ kind: 'resetRequested' }), NOW);
    db.seed(`${SecurityCountersCollection}/retention_activity`, { cutoff: 'x', updatedAt: '2026-12-17T08:00:00.000Z' });
    db.seed(`${SecurityCountersCollection}/push_abc`, { at: 'x', updatedAt: '2026-12-17T08:00:00.000Z' });
    db.seed(`${SecurityCountersCollection}/raised_abc`, { at: '2026-12-17T08:00:00.000Z', count: 10 });
    const docs = await readCounters('2026-12-17T07:00:00.000Z');
    expect(docs.map((d) => [d.kind, d.by])).toEqual(expect.arrayContaining([['resetRequested', 'account'], ['resetRequested', 'ip']]));
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({ m: { '05': 1 }, unknownNames: [] });
  });
});

describe('lastAttemptAt', () => {
  it('finds the newest minute', async () => {
    await countAttempt(attempt(), new Date('2026-12-17T08:02:10.000Z'));
    await countAttempt(attempt(), new Date('2026-12-17T08:09:10.000Z'));
    expect(await lastAttemptAt('loginFailed', 'uid-1234', NOW, 2)).toBe('2026-12-17T08:09:00.000Z');
  });

  it('finds an attempt of the previous hour', async () => {
    await countAttempt(attempt(), new Date('2026-12-17T07:41:00.000Z'));
    expect(await lastAttemptAt('loginFailed', 'uid-1234', NOW, 2)).toBe('2026-12-17T07:41:00.000Z');
  });

  it('is empty when there is none or it is older than the window', async () => {
    expect(await lastAttemptAt('loginFailed', 'uid-1234', NOW, 2)).toBe('');
    await countAttempt(attempt(), new Date('2026-12-17T04:41:00.000Z'));
    expect(await lastAttemptAt('loginFailed', 'uid-1234', NOW, 2)).toBe('');
  });
});

describe('claimFinding', () => {
  it('is true for 10, false for 10 again, true for 11', async () => {
    expect(await claimFinding('burst:scs:x', 10)).toBe(true);
    expect(await claimFinding('burst:scs:x', 10)).toBe(false);
    expect(await claimFinding('burst:scs:x', 11)).toBe(true);
    const [id] = db.ids(SecurityCountersCollection);
    expect(id).toBe(`raised_${hash16('burst:scs:x')}`);
    expect(db.dump(`${SecurityCountersCollection}/${id}`)).toMatchObject({ count: 11 });
  });

  it('lets exactly one of two racing claims win', async () => {
    db.holdCommits(2);
    const results = await Promise.all([claimFinding('k', 5), claimFinding('k', 5)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('expires after 7 days', async () => {
    await claimFinding('k', 1);
    const doc = db.dump(`${SecurityCountersCollection}/raised_${hash16('k')}`);
    const left = (doc?.['expireAt'] as { toMillis(): number }).toMillis() - Date.now();
    expect(left).toBeGreaterThan(7 * DAY - 60_000);
    expect(left).toBeLessThanOrEqual(7 * DAY);
  });
});

describe('releaseFinding', () => {
  it('lets the same count be claimed again', async () => {
    await claimFinding('k', 10);
    await releaseFinding('k');
    expect(db.ids(SecurityCountersCollection)).toEqual([]);
    expect(await claimFinding('k', 10)).toBe(true);
  });

  it('is a no-op for a claim that does not exist', async () => {
    await expect(releaseFinding('nope')).resolves.toBeUndefined();
  });
});
