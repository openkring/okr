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

import { raiseInputOf, raiseSurely } from './raise-surely';

const START = new Date('2026-12-18T10:15:00.000Z').getTime();
const DEADLINE_MS = 27_000;
const PATH = `${SecurityActivityCollection}/a1`;
const AT = new Date('2026-12-18T09:55:00.000Z');
const input: RaiseEventInput = {
  type: 'ransomware', tenants: [], subject: 'massWipe:acct@x', rules: ['massWipe'], score: 90, activityKey: 'a1', at: AT, count: 120, fields: { uid: 'u1', details: { x: 'y' } },
};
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
    const details = db.dump(PATH)?.['details'] as Record<string, string>;
    expect(details).toMatchObject({ signal: 'massWipe', raiseFailed: 'true', autoLock: stored });
    expect(raiseInputOf({ details, loginName: 'acct@x' })).toEqual({ ...input, fields: { uid: 'u1', loginName: 'acct@x', details: { signal: 'massWipe' } } });
    expect(log.error.mock.calls).toEqual([['test: raising ransomware failed for good (14)']]);
  });

  it('a later raise that goes through clears the mark and the stored lock decision', async () => {
    db.seed(PATH, { details: { signal: 'massWipe', raiseFailed: 'true', autoLock: 'true', raiseInput0: '{}' } });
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

  it('a failure again keeps the stored lock decision when asked to', async () => {
    failUntil(Infinity);
    const done = raiseSurely(input, { caller: 'test', autoLock: false, storeAutoLock: true, deadline: START + 3000, pending: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toBe(false);
    expect(db.dump(PATH)?.['details']).toMatchObject({ raiseFailed: 'true', autoLock: 'true' });
  });

  it.each([
    ['a storage rule', { ...input, subject: 'canary:bucket-1', rules: ['canary'], score: 100, fields: {} }],
    ['an infra change', { ...input, type: 'infraChange' as const, subject: 'secretChange:p:projects/x/secrets/y', rules: ['secretChange'], score: 70, fields: {} }],
    ['a credential change', { ...input, type: 'credentialChanged' as const, subject: 'u1', rules: ['password'], score: 40, severity: 'medium' as const }],
    ['a long subject', { ...input, subject: `massWipe:${'p'.repeat(1900)}` }],
  ])('stores %s so that the raise can be rebuilt exactly', async (_name, original) => {
    raiseMock.raise.mockRejectedValue(Object.assign(new Error('x'), { code: 14 }));
    const done = raiseSurely(original, { caller: 'test', autoLock: false, deadline: START + 1000 });
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    const details = db.dump(PATH)?.['details'] as Record<string, string>;
    for (const [k, v] of Object.entries(details)) if (k.startsWith('raiseInput')) expect(v.length).toBeLessThanOrEqual(1000);
    expect(raiseInputOf({ details })).toMatchObject({ ...original, fields: expect.anything() });
  });

  it('an activity without readable data gives no input', () => {
    expect(raiseInputOf({ details: { signal: 'massWipe', raiseFailed: 'true' } })).toBeUndefined();
    expect(raiseInputOf({ details: { raiseInput0: '{"subject":' } })).toBeUndefined();
  });
});
