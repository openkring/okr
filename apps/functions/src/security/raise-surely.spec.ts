import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: (await import('./testing/firestore-fake')).FakeFieldValue,
}));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: raiseMock.raise }));

import { raiseSurely } from './raise-surely';

const START = new Date('2026-12-18T10:15:00.000Z').getTime();
const DEADLINE_MS = 27_000;
const PATH = `${SecurityActivityCollection}/a1`;
const input = { type: 'ransomware', activityKey: 'a1' } as RaiseEventInput;
let db: FakeFirestore;
let attempts: number[];

const run = (autoLock: boolean, pending = false): Promise<boolean> =>
  raiseSurely(input, { caller: 'test', autoLock, deadline: START + DEADLINE_MS, pending });
const failUntil = (ms: number): void => {
  raiseMock.raise.mockImplementation(async () => {
    attempts.push(Date.now() - START);
    if (Date.now() - START < ms) throw Object.assign(new Error('secret text'), { code: 14 });
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  db = new FakeFirestore();
  dbRef.current = db;
  db.seed(PATH, { type: 'ransomware', details: { signal: 'massWipe' } });
  attempts = [];
  raiseMock.raise.mockReset();
  for (const f of Object.values(log)) f.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe('raiseSurely', () => {
  it('raises once and leaves the activity alone', async () => {
    failUntil(0);
    expect(await run(true)).toBe(true);
    expect(attempts).toEqual([0]);
    expect(db.dump(PATH)?.['details']).toEqual({ signal: 'massWipe' });
  });

  it('still gets an alarm out after an outage of 20 s', async () => {
    failUntil(20_000);
    const done = run(true);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(await done).toBe(true);
    expect(log.error).not.toHaveBeenCalled();
    expect(db.dump(PATH)?.['details']).toEqual({ signal: 'massWipe' });
  });

  it.each([[true, 'true'], [false, 'false']])('fails for good: growing pauses up to the deadline, then the mark with autoLock %s', async (autoLock, stored) => {
    failUntil(Infinity);
    const done = run(autoLock);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toBe(false);
    const pauses = attempts.slice(1).map((t, i) => t - attempts[i]);
    expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
    expect(new Set(pauses).size).toBe(pauses.length);
    expect(attempts.at(-1)).toBeGreaterThan(20_000);
    expect(attempts.at(-1)).toBeLessThan(DEADLINE_MS);
    expect(db.dump(PATH)?.['details']).toEqual({ signal: 'massWipe', raiseFailed: 'true', autoLock: stored });
    expect(log.error.mock.calls).toEqual([['test: raising ransomware failed for good (14)']]);
  });

  it('a later raise that goes through clears the mark and the stored lock decision', async () => {
    db.seed(PATH, { details: { signal: 'massWipe', raiseFailed: 'true', autoLock: 'true' } });
    failUntil(0);
    expect(await run(true, true)).toBe(true);
    expect(db.dump(PATH)?.['details']).toEqual({ signal: 'massWipe' });
  });

  it('an attempt that hangs is given up at the deadline and followed by no other', async () => {
    raiseMock.raise.mockImplementation(() => new Promise((_done, fail) => { setTimeout(() => fail(new Error('late')), 40_000); }));
    const done = run(true);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(await done).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(raiseMock.raise).toHaveBeenCalledTimes(1);
    expect(log.error.mock.calls).toEqual([['test: raising ransomware failed for good (timeout)']]);
  });
});
