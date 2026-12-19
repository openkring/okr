import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

// loginVerify only: a refusal is counted by IP, a failure of our own side is not, and the client
// gets the same answer either way. Replaced are only the edges: Firestore, Auth, the counters.
const state = vi.hoisted(() => ({
  db: undefined as unknown,
  counted: [] as Record<string, unknown>[],
  txFails: false,
  hang: false,
  signIns: [] as Record<string, unknown>[],
  /** a sign-in record that never ends */
  signInHangs: false,
  tokenClaims: [] as (object | undefined)[],
}));

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ getUser: async () => ({ disabled: false }), createCustomToken: async (uid: string, claims?: object) => { state.tokenClaims.push(claims); return `token-${uid}`; } }),
}));
vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyAuthenticationResponse: async () => ({ verified: true, authenticationInfo: { newCounter: 1 } }),
}));
vi.mock('../security/sign-in-check', () => ({
  RECORD_SIGN_IN_MS: 1_000,
  recordSignIn: async (s: Record<string, unknown>) => {
    state.signIns.push(s);
    if (state.signInHangs) await new Promise(() => undefined);
  },
}));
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
const req = (challengeId = 'unknownChallenge') => ({
  data: { op: 'loginVerify', tenantId: 'scs', challengeId, response: { id: 'cred' } },
  app: {}, rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'UA' }, ip: '203.0.113.7' },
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

let db: FakeFirestore;
beforeEach(() => {
  vi.useFakeTimers();
  db = new FakeFirestore();
  state.db = {
    collection: (n: string) => db.collection(n),
    runTransaction: (fn: never) => (state.txFails ? Promise.reject(new Error('firestore down')) : db.runTransaction(fn)),
  };
  state.counted = [];
  state.txFails = false;
  state.hang = false;
  state.signIns = [];
  state.signInHangs = false;
});
afterEach(() => { vi.useRealTimers(); });

describe('passkey loginVerify: counting for the security sweep', () => {
  it('a refusal counts by ip only, an unexpected failure does not, and both answers are identical', async () => {
    const refused = await call();
    expect(state.counted).toEqual([{ kind: 'loginFailed', account: '', known: false, ip: '203.0.113.7', loginName: '' }]);

    state.counted = [];
    state.txFails = true;
    const unexpected = await call();
    expect(state.counted).toEqual([]);

    expect(state.signIns).toEqual([]);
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

describe('passkey loginVerify: recording the sign-in', () => {
  const NOW = new Date('2026-12-14T10:15:00.000Z');
  beforeEach(() => {
    vi.setSystemTime(NOW);
    db.seed('webauthn-challenges/c1', {
      purpose: 'login', challenge: 'x', rpId: 'app.tenant.example', origin: 'https://app.tenant.example', tenantId: 'scs', expiresAt: NOW.getTime() + 60_000,
    });
    db.seed('passkeys/cred', { uid: 'u1', rpId: 'app.tenant.example', tenants: ['scs'], publicKey: 'AQ', counter: 0, transports: [] });
    db.seed('users/u1', { tenants: ['scs'] });
  });

  it('records a successful sign-in and answers with the token only', async () => {
    expect(await passkey.run(req('c1'))).toEqual({ token: 'token-u1' });
    expect(state.tokenClaims).toContainEqual({ authProof: 'passkey' });
    expect(state.signIns).toEqual([{ uid: 'u1', method: 'passkey', at: NOW.toISOString(), ip: '203.0.113.7', userAgent: 'UA' }]);
  });

  it('answers after 1 s when recording hangs', async () => {
    state.signInHangs = true;
    let answer: unknown;
    void passkey.run(req('c1')).then((r) => { answer = r; });
    await vi.advanceTimersByTimeAsync(999);
    expect(state.signIns).toHaveLength(1);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toEqual({ token: 'token-u1' });
  });
});
