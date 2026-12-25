// apps/functions/src/_gateway/quota.spec.ts
import { beforeEach, describe, it, expect, vi } from 'vitest';

const state = vi.hoisted(() => ({ docs: {} as Record<string, { count: number }>, fail: false }));
vi.mock('firebase-admin/firestore', () => ({
  FieldValue: {},
  Timestamp: { fromMillis: (ms: number) => ms },
  getFirestore: () => ({
    collection: () => ({ doc: (id: string) => id }),
    runTransaction: async (fn: (tx: unknown) => Promise<boolean>) => {
      if (state.fail) throw new Error('firestore down');
      return fn({
        get: async (id: string) => ({ data: () => state.docs[id] }),
        set: (id: string, value: { count: number }) => { state.docs[id] = value; },
      });
    },
  }),
}));

import { dayKey, monthKey, reserveDailyCall } from './quota';

describe('monthKey', () => {
  it('formats YYYY-MM in UTC', () => {
    expect(monthKey(new Date('2026-07-23T10:00:00Z').getTime())).toBe('2026-07');
    expect(monthKey(new Date('2026-01-01T00:00:00Z').getTime())).toBe('2026-01');
    expect(monthKey(new Date('2026-12-31T23:59:59Z').getTime())).toBe('2026-12');
  });
});

describe('dayKey', () => {
  it('formats YYYY-MM-DD in UTC', () => {
    expect(dayKey(Date.parse('2026-01-02T00:00:00Z'))).toBe('2026-01-02');
    expect(dayKey(Date.parse('2026-12-31T23:59:59Z'))).toBe('2026-12-31');
  });
});

describe('reserveDailyCall', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  beforeEach(() => { state.docs = {}; state.fail = false; });

  it('grants exactly `cap` calls a day and starts again the next day', async () => {
    expect([await reserveDailyCall('p', 2, now), await reserveDailyCall('p', 2, now), await reserveDailyCall('p', 2, now)]).toEqual([true, true, false]);
    expect(state.docs['p_2026-12-25'].count).toBe(2);
    expect(await reserveDailyCall('p', 2, now + 86_400_000)).toBe(true);
  });

  it('refuses when the counter cannot be read', async () => {
    state.fail = true;
    expect(await reserveDailyCall('p', 2, now)).toBe(false);
  });
});
