import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  /** per collection: the page sizes the query returns, one entry per get() */
  pages: {} as Record<string, number[]>,
  queries: [] as { collection: string; filters: string[] }[],
  deleted: {} as Record<string, number>,
}));

vi.mock('firebase-admin/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase-admin/firestore')>();
  const query = (collection: string, filters: string[]) => ({
    where: (field: string, op: string, value: string) => query(collection, [...filters, `${field} ${op} ${value}`]),
    limit: () => query(collection, filters),
    get: async () => {
      state.queries.push({ collection, filters });
      const size = state.pages[collection]?.shift() ?? 0;
      return { size, docs: Array.from({ length: size }, () => ({ ref: collection })) };
    },
  });
  return {
    ...actual,
    getFirestore: () => ({
      collection: (name: string) => query(name, []),
      batch: () => ({
        delete: (ref: string) => { state.deleted[ref] = (state.deleted[ref] ?? 0) + 1; },
        commit: async () => undefined,
      }),
    }),
  };
});

import { LOG_BATCH_SIZE, LOG_MAX_BATCHES, runLogRetention } from './log-retention';

describe('runLogRetention', () => {
  beforeEach(() => {
    state.pages = {};
    state.queries = [];
    state.deleted = {};
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2028, 5, 15, 3, 15, 0));
  });
  afterEach(() => vi.useRealTimers());

  it('cuts sessions after 12 months and activities after 24, never a blank date', async () => {
    await runLogRetention();
    expect(state.queries).toEqual([
      { collection: 'sessions', filters: ['startedAt > ', 'startedAt < 20270615031500'] },
      { collection: 'activities', filters: ['timestamp > ', 'timestamp < 20260615031500'] },
    ]);
  });

  it('keeps reading until a page is not full', async () => {
    state.pages = { sessions: [LOG_BATCH_SIZE, 3], activities: [2] };
    await runLogRetention();
    expect(state.deleted).toEqual({ sessions: LOG_BATCH_SIZE + 3, activities: 2 });
  });

  it('stops after the cap, so one night cannot use up the shared slot', async () => {
    state.pages = { sessions: Array(LOG_MAX_BATCHES + 5).fill(LOG_BATCH_SIZE) };
    await runLogRetention();
    expect(state.deleted['sessions']).toBe(LOG_MAX_BATCHES * LOG_BATCH_SIZE);
  });
});
