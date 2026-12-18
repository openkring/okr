import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection, SecurityEventCollection } from '@okr/shared-models';
import type { SecurityEventHistoryEntry } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

import { chainedEntry } from './history';
import { lockForEvent, setLock } from './lock';

const LOCK = 'security/lock';
const HISTORY = `${LOCK}/history`;
const T0 = '2026-12-18T10:00:00.000Z';
const T1 = '2026-12-18T10:05:00.000Z';
let db: FakeFirestore;

const entry = (n: number) => db.dump(`${HISTORY}/${String(n).padStart(6, '0')}`) as unknown as SecurityEventHistoryEntry;
const lock = (reason = 'Verdacht') => setLock({ readOnly: true, by: 'op1', reason, eventKey: '' });
const unlock = (reason = 'geprüft') => setLock({ readOnly: false, by: 'op1', reason, eventKey: '' });
const auto = (eventKey = 'e1', activityKey = 'a1') => lockForEvent({ eventKey, activityKey, rule: 'massWipe' });

/** Every entry follows its predecessor and the head on the doc names the last one. */
function expectChain(size: number): void {
  expect(db.ids(HISTORY)).toHaveLength(size);
  let prev = '';
  for (let n = 1; n <= size; n++) {
    const { hash, prevHash, at, ...input } = entry(n);
    expect(prevHash).toBe(prev);
    vi.setSystemTime(new Date(at));
    expect(chainedEntry(input, prevHash).hash).toBe(hash);
    prev = hash;
  }
  expect(db.dump(LOCK)).toMatchObject({ historyCount: size, historyHash: prev });
}

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(T0));
  for (const id of ['e1', 'e2']) db.seed(`${SecurityEventCollection}/${id}`, { status: 'open', severity: 'high', historyCount: 0, historyHash: '' });
});
afterEach(() => { vi.useRealTimers(); });

describe('setLock', () => {
  it('locks and unlocks with one chained entry each, in the transaction of the lock doc', async () => {
    expect(await setLock({ readOnly: true, by: 'op1', reason: 'Verdacht', eventKey: 'e1' })).toBe(true);
    expect(db.commits).toBe(1);
    expect(db.dump(LOCK)).toMatchObject({ readOnly: true, since: T0, by: 'op1', reason: 'Verdacht', eventKey: 'e1' });
    expect(entry(1)).toMatchObject({ by: 'op1', kind: 'action', details: { action: 'lock', eventKey: 'e1' } });
    vi.setSystemTime(new Date(T1));
    expect(await unlock()).toBe(true);
    expect(db.commits).toBe(2);
    expect(db.dump(LOCK)).toMatchObject({ readOnly: false, since: T1, by: 'op1', reason: 'geprüft', eventKey: '' });
    expect(entry(2)).toMatchObject({ kind: 'action', details: { action: 'unlock' } });
    expectChain(2);
  });

  it('locking twice keeps the first lock and writes no second entry', async () => {
    await lock('erste');
    const before = db.dump(LOCK);
    vi.setSystemTime(new Date(T1));
    expect(await lock('zweite')).toBe(false);
    expect(db.dump(LOCK)).toEqual(before);
    expectChain(1);
  });

  it('unlocking open writes creates nothing', async () => {
    expect(await unlock()).toBe(false);
    expect(db.dump(LOCK)).toBeUndefined();
    expect(db.ids(HISTORY)).toEqual([]);
  });

  it('continues the chain when the lock doc was deleted by hand', async () => {
    await lock();
    const first = entry(1);
    db.remove(LOCK);
    await lock('erneut');
    expect(entry(1)).toEqual(first);
    expectChain(2);
  });

  it('two parallel locks: one lock, one entry', async () => {
    db.holdCommits(2);
    expect((await Promise.all([lock('a'), lock('b')])).sort()).toEqual([false, true]);
    expectChain(1);
  });
});

describe('lockForEvent', () => {
  it('locks with a fixed reason and notes it in the history of the event', async () => {
    expect(await auto()).toBe(true);
    expect(db.commits).toBe(1);
    expect(db.dump(LOCK)).toMatchObject({ readOnly: true, since: T0, by: 'auto:massWipe', reason: 'Automatische Sperre durch die Regel massWipe', eventKey: 'e1' });
    expectChain(1);
    expect(db.dump(`${SecurityEventCollection}/e1/history/000001`)).toMatchObject({ by: 'auto:massWipe', kind: 'action', details: { action: 'lock' } });
    expect(db.dump(`${SecurityEventCollection}/e1`)).toMatchObject({ status: 'open', historyCount: 1 });
  });

  it('keeps its claim for at least 7 days, in the TTL field', async () => {
    await auto();
    const ids = db.ids(SecurityCountersCollection);
    expect(ids).toHaveLength(2); // the event and the activity
    for (const id of ids) {
      const expireAt = db.dump(`${SecurityCountersCollection}/${id}`)?.['expireAt'] as { toMillis(): number };
      expect(expireAt.toMillis() - Date.parse(T0)).toBe(7 * 24 * 3_600_000);
    }
  });

  it('does not lock again for the same event after the operator lifted the lock', async () => {
    await auto();
    await unlock();
    expect(await auto()).toBe(false);
    expect(await auto('e1', 'a2')).toBe(false); // a later raise
    expect(db.dump(LOCK)).toMatchObject({ readOnly: false });
    expectChain(2);
  });

  it('a redelivery that opened a follow-up event does not lock, a new finding in it does', async () => {
    await auto('e1', 'a1');
    await auto('e1', 'a2');
    await unlock();
    expect(await auto('e2', 'a1')).toBe(false);
    expect(await auto('e2', 'a2')).toBe(false);
    expect(db.dump(LOCK)).toMatchObject({ readOnly: false });
    expect(await auto('e2', 'a3')).toBe(true);
  });

  it('leaves a manual lock untouched and does not lock later when it is lifted', async () => {
    await lock('von Hand');
    const before = db.dump(LOCK);
    vi.setSystemTime(new Date(T1));
    expect(await auto()).toBe(false);
    expect(db.dump(LOCK)).toEqual(before);
    expect(db.ids(`${SecurityEventCollection}/e1/history`)).toEqual([]);
    await unlock();
    expect(await auto()).toBe(false);
    expect(db.dump(LOCK)).toMatchObject({ readOnly: false });
    expectChain(2);
  });

  it('a failure leaves neither claim nor lock, so the retry locks', async () => {
    const run = db.runTransaction.bind(db);
    const spy = vi.spyOn(db, 'runTransaction').mockImplementationOnce(async (fn) => {
      await run(async (tx) => { await fn(tx); tx.writes.length = 0; });
      throw Object.assign(new Error('x'), { code: 14 });
    });
    await expect(auto()).rejects.toThrow();
    expect(db.ids(SecurityCountersCollection)).toEqual([]);
    expect(db.dump(LOCK)).toBeUndefined();
    spy.mockRestore();
    expect(await auto()).toBe(true);
  });
});
