import { describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }));
vi.mock('firebase-admin/storage', () => ({ getStorage: vi.fn() }));

import { syncPortrait } from './avatar-mirror';

type Data = Record<string, unknown>;

/** A Firestore stand-in: docs by path, a transaction that reads and records updates. */
function fakeDb(docs: Record<string, Data>) {
  const updates: { path: string; data: Data }[] = [];
  let transactions = 0;
  const ref = (path: string) => ({ path });
  const tx = {
    get: async (r: { path: string }) => ({
      exists: r.path in docs,
      get: (field: string) => docs[r.path]?.[field],
    }),
    update: (r: { path: string }, data: Data) => {
      updates.push({ path: r.path, data });
    },
  };
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
    runTransaction: async <T>(fn: (t: typeof tx) => Promise<T>) => {
      transactions++;
      return fn(tx);
    },
  };
  return { db, updates, transactions: () => transactions };
}

describe('syncPortrait', () => {
  it('copies the fresh person tenants onto the portrait inside a transaction', async () => {
    const f = fakeDb({ 'persons/p1': { tenants: ['scs', 'kwa'] }, 'avatars/person.p1': { tenants: ['scs'] } });
    expect(await syncPortrait('p1', f.db as never)).toBe(true);
    expect(f.transactions()).toBe(1);
    expect(f.updates).toEqual([{ path: 'avatars/person.p1', data: { tenants: ['scs', 'kwa'] } }]);
  });

  it('does nothing when the portrait does not exist', async () => {
    const f = fakeDb({ 'persons/p1': { tenants: ['scs'] } });
    expect(await syncPortrait('p1', f.db as never)).toBe(false);
    expect(f.updates).toEqual([]);
  });

  it('does nothing when the portrait already carries the person tenants', async () => {
    const f = fakeDb({ 'persons/p1': { tenants: ['kwa', 'scs'] }, 'avatars/person.p1': { tenants: ['scs', 'kwa'] } });
    expect(await syncPortrait('p1', f.db as never)).toBe(false);
    expect(f.updates).toEqual([]);
  });

  it('does nothing when the person is gone (the delete branch handles it)', async () => {
    const f = fakeDb({ 'avatars/person.p1': { tenants: ['scs'] } });
    expect(await syncPortrait('p1', f.db as never)).toBe(false);
    expect(f.updates).toEqual([]);
  });

  it('never copies system onto the portrait', async () => {
    const f = fakeDb({ 'persons/p1': { tenants: ['scs', 'system'] }, 'avatars/person.p1': { tenants: ['kwa'] } });
    expect(await syncPortrait('p1', f.db as never)).toBe(true);
    expect(f.updates).toEqual([{ path: 'avatars/person.p1', data: { tenants: ['scs'] } }]);
  });
});
