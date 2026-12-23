import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ docs: {} as Record<string, Record<string, unknown>> }));

vi.mock('firebase-admin/firestore', async (importOriginal) => {
  const original = await importOriginal<typeof import('firebase-admin/firestore')>();
  const ref = (id: string) => ({ id });
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn({
      get: async (r: { id: string }) => ({ exists: r.id in state.docs, data: () => state.docs[r.id] }),
      set: (r: { id: string }, data: Record<string, unknown>) => { state.docs[r.id] = data; },
      delete: (r: { id: string }) => { delete state.docs[r.id]; },
    }),
  };
  return { ...original, getFirestore: () => db };
});

import { reserveRateLimitSlot, retryAfterSeconds } from './rate-limiter';

const KEY = '_rateLimits/drawingPdf_u1';

describe('retryAfterSeconds', () => {
  it('is 0 for a free slot and the rounded rest (at least 1) for a taken one', () => {
    expect(retryAfterSeconds(undefined, 1000, 60_000)).toBe(0);
    expect(retryAfterSeconds(0, 60_000, 60_000)).toBe(0);
    expect(retryAfterSeconds(0, 20_000, 60_000)).toBe(40);
    expect(retryAfterSeconds(0, 59_900, 60_000)).toBe(1);
  });
});

describe('reserveRateLimitSlot', () => {
  beforeEach(() => {
    state.docs = {};
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('takes a free slot and refuses a second call within the interval', async () => {
    await reserveRateLimitSlot('u1', 'drawingPdf', 60_000);
    expect(state.docs[KEY]['userId']).toBe('u1');

    vi.setSystemTime(new Date('2026-12-23T10:00:30Z'));
    await expect(reserveRateLimitSlot('u1', 'drawingPdf', 60_000))
      .rejects.toMatchObject({ code: 'resource-exhausted', details: { retryAfterSeconds: 30 } });

    vi.setSystemTime(new Date('2026-12-23T10:01:00Z'));
    await expect(reserveRateLimitSlot('u1', 'drawingPdf', 60_000)).resolves.toBeTypeOf('function');
  });

  it('keeps other users and buckets apart', async () => {
    await reserveRateLimitSlot('u1', 'drawingPdf', 60_000);
    await expect(reserveRateLimitSlot('u2', 'drawingPdf', 60_000)).resolves.toBeTypeOf('function');
    await expect(reserveRateLimitSlot('u1', 'docGen', 60_000)).resolves.toBeTypeOf('function');
  });

  it('release gives the slot back: removed when it was free, restored when it was used before', async () => {
    const release = await reserveRateLimitSlot('u1', 'drawingPdf', 60_000);
    await release();
    expect(state.docs[KEY]).toBeUndefined();
    await expect(reserveRateLimitSlot('u1', 'drawingPdf', 60_000)).resolves.toBeTypeOf('function');

    const before = state.docs[KEY];
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    const second = await reserveRateLimitSlot('u1', 'drawingPdf', 60_000);
    await second();
    expect(state.docs[KEY]).toEqual(before);
  });

  it('release changes nothing once another call took the slot since', async () => {
    const release = await reserveRateLimitSlot('u1', 'drawingPdf', 60_000);
    state.docs[KEY] = { ...state.docs[KEY], lastAt: (await import('firebase-admin/firestore')).Timestamp.fromMillis(Date.now() + 5) };
    const taken = state.docs[KEY];
    await release();
    expect(state.docs[KEY]).toBe(taken);
  });
});
