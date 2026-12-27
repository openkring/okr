import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { otherGrantInUse, revokeUnlessShared } from './grant-use';

let db: FakeFirestore;
beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
});

const OWN = 'calendar-syncs/u1_t1';
const EMAIL = 'anna@example.com';

describe('otherGrantInUse', () => {
  it('ignores the own doc, revoked syncs, inactive connections and other accounts', async () => {
    db.seed(OWN, { accountEmail: EMAIL, state: 'active' });
    db.seed('calendar-syncs/u1_t2', { accountEmail: EMAIL, state: 'revoked' });
    db.seed('provider-connections/c1', { accountEmail: EMAIL, status: 'revoked' });
    db.seed('provider-connections/c2', { accountEmail: 'other@example.com', status: 'active' });
    expect(await otherGrantInUse(EMAIL, OWN)).toBe(false);
  });
  it.each([
    ['provider-connections/c1', { status: 'active' }],
    ['calendar-syncs/u1_t2', { state: 'active' }],
    ['calendar-syncs/u1_t2', { state: 'error' }],
  ])('counts %s %j', async (path, data) => {
    db.seed(path, { accountEmail: EMAIL, ...data });
    expect(await otherGrantInUse(EMAIL, OWN)).toBe(true);
  });
});

describe('revokeUnlessShared', () => {
  const run = async (deps: { other?: () => Promise<boolean>; revoke?: () => Promise<void> }, email = EMAIL) => {
    const revokeToken = vi.fn(deps.revoke ?? (async () => undefined));
    await revokeUnlessShared('tok', email, OWN, { otherGrantInUse: deps.other ?? (async () => false), revokeToken });
    return revokeToken;
  };
  it('revokes a grant nobody else uses', async () => {
    expect(await run({})).toHaveBeenCalledWith('tok');
  });
  it('keeps a shared grant, and one whose use cannot be told', async () => {
    expect(await run({ other: async () => true })).not.toHaveBeenCalled();
    expect(await run({ other: async () => { throw new Error('firestore'); } })).not.toHaveBeenCalled();
    expect(await run({}, '')).not.toHaveBeenCalled();
  });
  it('does not throw when Google refuses', async () => {
    await expect(run({ revoke: async () => { throw new Error('500'); } })).resolves.toBeDefined();
  });
});
