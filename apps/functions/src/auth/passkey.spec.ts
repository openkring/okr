import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

// loginVerify only: a refusal is counted by IP, a failure of our own side is not, and the client
// gets the same answer either way. Replaced are only the edges: Firestore, Auth, the counters.
const state = vi.hoisted(() => ({
  db: undefined as unknown,
  counted: [] as Record<string, unknown>[],
  txFails: false,
  hang: false,
}));

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({}) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@okr/shared-util-functions', () => ({ checkAppCheckToken: () => undefined, getCallerContext: async () => ({ tenantId: 'scs' }) }));
vi.mock('./login-id', () => ({ tenantAppDomain: async () => 'app.tenant.example' }));
vi.mock('../security/counters', () => ({
  countAttempt: async (a: Record<string, unknown>) => {
    state.counted.push(a);
    if (state.hang) await new Promise(() => undefined);
  },
}));

import { passkey } from './passkey';

const FLOOR = 900;
const req = () => ({
  data: { op: 'loginVerify', tenantId: 'scs', challengeId: 'unknownChallenge', response: { id: 'cred' } },
  app: {}, rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7' }, ip: '203.0.113.7' },
}) as never;

/** Settles the call through its floor; returns when it settled (virtual ms) and with what. */
async function call(): Promise<{ at: number; error?: { code: string; message: string } }> {
  const start = Date.now();
  let at = -1;
  const settled = passkey.run(req()).then(() => ({ at: -1, error: undefined }), (error) => ({ at: Date.now() - start, error }));
  await vi.advanceTimersByTimeAsync(5_000);
  const r = await settled;
  at = r.at;
  return { at, error: r.error };
}

beforeEach(() => {
  vi.useFakeTimers();
  const db = new FakeFirestore();
  state.db = {
    collection: (n: string) => db.collection(n),
    runTransaction: (fn: never) => (state.txFails ? Promise.reject(new Error('firestore down')) : db.runTransaction(fn)),
  };
  state.counted = [];
  state.txFails = false;
  state.hang = false;
});
afterEach(() => { vi.useRealTimers(); });

describe('passkey loginVerify: counting for the security sweep', () => {
  it('a refusal counts by ip only, an unexpected failure does not, and both answers are identical', async () => {
    const refused = await call();
    expect(state.counted).toEqual([{ kind: 'loginFailed', account: '', known: false, ip: '203.0.113.7', tenants: ['scs'], loginName: '' }]);

    state.counted = [];
    state.txFails = true;
    const unexpected = await call();
    expect(state.counted).toEqual([]);

    expect(refused.error).toMatchObject({ code: 'unauthenticated', message: 'Anmeldung nicht erfolgreich' });
    expect(unexpected.error).toEqual(refused.error);
    expect(unexpected.at).toBe(refused.at);
  });

  it('a counter that never answers does not delay the answer past the floor', async () => {
    state.hang = true;
    expect((await call()).at).toBe(FLOOR);
    expect(state.counted).toHaveLength(1);
  });
});
