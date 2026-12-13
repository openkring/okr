import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  tokens: [] as { uid: string; token: string }[],
  ledgers: new Map<string, Record<string, unknown>>(),
  failGroup: false,
  queries: 0,
}));

vi.mock('firebase-admin/firestore', () => {
  const db = {
    collectionGroup: () => ({
      where: (_field: string, _op: string, values: string[]) => ({
        get: async () => {
          store.queries++;
          if (store.failGroup) throw new Error('missing index');
          return {
            docs: store.tokens.filter((t) => values.includes(t.token)).map((t) => ({
              ref: { parent: { parent: { id: t.uid } } },
              data: () => ({ token: t.token }),
            })),
          };
        },
      }),
    }),
    doc: (path: string) => ({ path }),
    getAll: async (...refs: { path: string }[]) => refs.map((r) => ({ exists: store.ledgers.has(r.path), data: () => store.ledgers.get(r.path) })),
  };
  return { getFirestore: () => db, FieldValue: { serverTimestamp: () => 'ts' } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

import { readTargetBadges } from './device-sum';

const ledger = (tasks: number) => ({ chat: 0, tasks, invitations: 0, seen: [], fromApp: true });

describe('readTargetBadges', () => {
  beforeEach(() => {
    store.tokens = [];
    store.ledgers.clear();
    store.failGroup = false;
    store.queries = 0;
  });

  it('sums every account holding an iOS token (the portal)', async () => {
    store.tokens = [{ uid: 'scsUid', token: 'T' }, { uid: 'bkgUid', token: 'T' }];
    store.ledgers.set('users/scsUid/badge/counts', ledger(2));
    store.ledgers.set('users/bkgUid/badge/counts', ledger(3));
    const badgeOf = await readTargetBadges([{ token: 'T', uid: 'scsUid', platform: 'ios' }], 'test');
    expect(badgeOf({ token: 'T', uid: 'scsUid', platform: 'ios' })).toBe(5);
  });

  it('keeps the account sum for android and web tokens, without a group lookup', async () => {
    store.tokens = [{ uid: 'a', token: 'W' }, { uid: 'b', token: 'W' }];
    store.ledgers.set('users/a/badge/counts', ledger(1));
    store.ledgers.set('users/b/badge/counts', ledger(4));
    const badgeOf = await readTargetBadges([{ token: 'W', uid: 'a', platform: 'web' }], 'test');
    expect(badgeOf({ token: 'W', uid: 'a', platform: 'web' })).toBe(1);
    expect(store.queries).toBe(0);
  });

  it('falls back to the account sum when the group lookup fails', async () => {
    store.failGroup = true;
    store.ledgers.set('users/a/badge/counts', ledger(6));
    const badgeOf = await readTargetBadges([{ token: 'T', uid: 'a', platform: 'ios' }], 'test');
    expect(badgeOf({ token: 'T', uid: 'a', platform: 'ios' })).toBe(6);
  });

  it('is unknown without a written ledger and without a uid', async () => {
    store.tokens = [{ uid: 'a', token: 'T' }];
    const badgeOf = await readTargetBadges([{ token: 'T', uid: 'a', platform: 'ios' }], 'test');
    expect(badgeOf({ token: 'T', uid: 'a', platform: 'ios' })).toBeUndefined();
    expect(badgeOf({ token: 'T', uid: '', platform: 'ios' })).toBeUndefined();
  });

  it('queries at most 30 tokens at once', async () => {
    const targets = Array.from({ length: 31 }, (_, i) => ({ token: `t${i}`, uid: `u${i}`, platform: 'ios' as const }));
    await readTargetBadges(targets, 'test');
    expect(store.queries).toBe(2);
  });
});
