import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

// Drives the callable with `.run(req)`; replaced are only its edges: Firestore (in memory), Auth,
// the Firebase sign-in endpoint (fetch), the user lookup and the security counters.
const state = vi.hoisted(() => ({
  db: undefined as unknown,
  user: undefined as { uid: string; data: Record<string, unknown> } | undefined,
  password: 'right',
  counted: [] as Record<string, unknown>[],
  countFails: false,
  /** a counter that never answers */
  hang: false,
  lookupFails: false,
  signIns: [] as Record<string, unknown>[],
  /** a sign-in record that never ends */
  signInHangs: false,
  tokenFails: false,
  tokenClaims: [] as (object | undefined)[],
  blocked: false,
  blockMs: 0,
  blockChecks: [] as Record<string, unknown>[],
}));

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: async () => ({ email: 'anna@login.tenant.example' }),
    createCustomToken: async (uid: string, claims?: object) => {
      state.tokenClaims.push(claims);
      if (state.tokenFails) throw new Error('token');
      return `token-${uid}`;
    },
  }),
}));
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'key' }) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@okr/shared-util-functions', () => ({ checkAppCheckToken: () => undefined }));
vi.mock('./login-id', () => ({
  findUserByLoginId: async (_tenant: string, loginId: string) => {
    if (state.lookupFails) throw new Error('lookup down');
    return loginId === 'anna' ? state.user : undefined;
  },
  tenantAppDomain: async () => 'app.tenant.example',
}));
vi.mock('../security/sign-in-check', () => ({
  RECORD_SIGN_IN_MS: 1_000,
  recordSignIn: async (s: Record<string, unknown>) => {
    state.signIns.push(s);
    if (state.signInHangs) await new Promise(() => undefined);
  },
}));
vi.mock('../security/sign-in-block', () => ({
  isSignInBlocked: async (s: Record<string, unknown>) => { state.blockChecks.push(s); await new Promise((r) => setTimeout(r, state.blockMs)); return state.blocked; },
}));
vi.mock('../security/counters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../security/counters')>();
  return {
    ...actual,
    countAttempt: async (a: Record<string, unknown>) => {
      state.counted.push(a);
      if (state.hang) await new Promise(() => undefined);
      if (state.countFails) await actual.countAttempt(a as never);
    },
    countAttemptAfter: async (resolve: () => Promise<Record<string, unknown>>) => {
      state.counted.push(await resolve());
      if (state.hang) await new Promise(() => undefined);
    },
  };
});

import { createHash } from 'node:crypto';
import { loginWithLoginId } from './login-with-login-id';

const FLOOR = 900;
const req = (data: Record<string, unknown>) => ({
  data, app: {}, rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7', 'x-firebase-appcheck': 'tok', 'user-agent': 'UA' }, ip: '203.0.113.7' },
}) as never;

/** Runs the callable through its 900 ms floor; resolves to the value or the error. */
async function call(data: Record<string, unknown>): Promise<{ value?: unknown; error?: { code: string; message: string } }> {
  const settled = loginWithLoginId.run(req(data)).then((value) => ({ value }), (error) => ({ error }));
  await vi.advanceTimersByTimeAsync(FLOOR + 100);
  return settled as never;
}

let db: FakeFirestore;
beforeEach(() => {
  vi.useFakeTimers();
  db = new FakeFirestore();
  state.db = db;
  state.user = { uid: 'uid-anna', data: {} };
  state.password = 'right';
  state.counted = [];
  state.countFails = false;
  state.hang = false;
  state.lookupFails = false;
  state.signIns = [];
  state.signInHangs = false;
  state.tokenFails = false;
  state.tokenClaims = [];
  state.blocked = false;
  state.blockMs = 0;
  state.blockChecks = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const ok = (JSON.parse(init.body) as { password: string }).password === state.password;
    return { ok, json: async () => (ok ? {} : { error: { message: 'INVALID_PASSWORD' } }) };
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const login = (loginId: string, password = 'wrong') => ({ tenantId: 'scs', loginId, password });
const throttleId = (loginId: string) => createHash('sha256').update(`scs:${loginId}`).digest('hex');

describe('loginWithLoginId: counting for the security sweep', () => {
  it('a wrong password and an unknown name give the same answer and both count', async () => {
    const wrong = await call(login('anna'));
    const unknown = await call(login('berta'));
    expect(wrong.error).toMatchObject({ code: 'unauthenticated', message: 'Anmeldung nicht erfolgreich' });
    expect(unknown.error).toEqual(wrong.error);
    expect(state.counted).toEqual([
      { kind: 'loginFailed', account: 'uid-anna', known: true, ip: '203.0.113.7', loginName: 'anna' },
      { kind: 'loginFailed', account: 'scs:berta', known: false, ip: '203.0.113.7', loginName: 'berta' },
    ]);
  });

  it('a locked account still counts the attempt', async () => {
    db.seed(`login-throttle/${throttleId('anna')}`, { failures: 5, lockedUntil: Date.now() + 60_000 });
    const result = await call(login('anna', 'right'));
    expect(result.error).toMatchObject({ code: 'resource-exhausted' });
    expect(state.counted).toEqual([expect.objectContaining({ account: 'uid-anna', known: true, loginName: 'anna' })]);
  });

  it('a locked unknown name counts under the prefixed name', async () => {
    db.seed(`login-throttle/${throttleId('berta')}`, { failures: 5, lockedUntil: Date.now() + 60_000 });
    await call(login('berta'));
    expect(state.counted).toEqual([expect.objectContaining({ account: 'scs:berta', known: false })]);
  });

  it('a successful login, a name that breaks the pattern and an unexpected error do not count', async () => {
    expect((await call(login('anna', 'right'))).value).toEqual({ token: 'token-uid-anna' });
    expect(state.tokenClaims).toContainEqual({ authProof: 'password' });
    expect((await call(login('a b!'))).error).toMatchObject({ code: 'unauthenticated' });
    vi.stubGlobal('fetch', async () => { throw new Error('network'); });
    expect((await call(login('anna'))).error).toMatchObject({ code: 'unauthenticated' });
    expect(state.counted).toEqual([]);
  });

  it('a counter failure leaves the answer unchanged', async () => {
    const reference = await call(login('anna'));
    state.counted = [];
    state.countFails = true;
    state.db = {
      collection: (name: string) => name === 'security-counters'
        ? { doc: () => ({ set: () => Promise.reject(new Error('boom')) }) }
        : db.collection(name),
      runTransaction: (fn: never) => db.runTransaction(fn),
    };
    const failing = await call(login('anna'));
    expect(failing).toEqual(reference);
    expect(state.counted).toHaveLength(1);
  });
});

describe('loginWithLoginId: a blocked sign-in (spec 1.228, Plan F)', () => {
  beforeEach(() => { state.blocked = true; });

  it('answers like a wrong password: no token, no failure counted, no lockout, the throttle as it was', async () => {
    const path = `login-throttle/${throttleId('anna')}`;
    db.seed(path, { failures: 4, windowStart: Date.now(), lockedUntil: 0 });
    const before = db.dump(path);
    const blocked = await call(login('anna', 'right'));
    expect(blocked.error).toMatchObject({ code: 'unauthenticated', message: 'Anmeldung nicht erfolgreich' });
    expect(db.dump(path)).toEqual(before);
    expect(state).toMatchObject({ tokenClaims: [], signIns: [], counted: [] });
    db.remove(path);
    expect((await call(login('anna'))).error).toEqual(blocked.error);
  });

  it('asks with the account, the address and the stored users doc, and only after the right password', async () => {
    await call(login('anna'));
    await call(login('berta'));
    expect(state.blockChecks).toEqual([]);
    await call(login('anna', 'right'));
    expect(state.blockChecks).toEqual([{ uid: 'uid-anna', ip: '203.0.113.7', userAgent: 'UA', method: 'loginId', user: {} }]);
  });

  it.each([0, 600])('answers at the floor when the check takes %i ms', async (ms) => {
    state.blockMs = ms;
    const start = Date.now();
    const settled = loginWithLoginId.run(req(login('anna', 'right'))).then(() => -1, () => Date.now() - start);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await settled).toBe(FLOOR);
  });
});

describe('loginWithLoginId: a slow counter never delays the answer', () => {
  /** The virtual time at which the call settles, in ms after the start. */
  async function settlesAt(data: Record<string, unknown>): Promise<number> {
    let at = -1;
    const start = Date.now();
    const settled = loginWithLoginId.run(req(data)).then(() => undefined, () => undefined).then(() => { at = Date.now() - start; });
    await vi.advanceTimersByTimeAsync(5_000);
    await settled;
    return at;
  }

  it('a known and an unknown name both answer at the floor', async () => {
    state.hang = true;
    expect(await settlesAt(login('anna'))).toBe(FLOOR);
    expect(await settlesAt(login('berta'))).toBe(FLOOR);
    expect(state.counted).toHaveLength(2);
  });

  it('a locked account answers at the floor too', async () => {
    state.hang = true;
    db.seed(`login-throttle/${throttleId('anna')}`, { failures: 5, lockedUntil: Date.now() + 60_000 });
    expect(await settlesAt(login('anna'))).toBe(FLOOR);
    expect(state.counted).toHaveLength(1);
  });
});

describe('loginWithLoginId: a failed lookup in the locked path', () => {
  it('counts by ip only, not as an unknown name', async () => {
    db.seed(`login-throttle/${throttleId('anna')}`, { failures: 5, lockedUntil: Date.now() + 60_000 });
    state.lookupFails = true;
    expect((await call(login('anna'))).error).toMatchObject({ code: 'resource-exhausted' });
    expect(state.counted).toEqual([{ kind: 'loginFailed', account: '', known: false, ip: '203.0.113.7', loginName: '' }]);
  });
});

describe('loginWithLoginId: recording the sign-in', () => {
  it('records a successful sign-in with its server time, ip and user agent', async () => {
    vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z'));
    expect((await call(login('anna', 'right'))).value).toEqual({ token: 'token-uid-anna' });
    expect(state.signIns).toEqual([
      { uid: 'uid-anna', method: 'loginId', at: '2026-12-14T10:15:00.000Z', ip: '203.0.113.7', userAgent: 'UA' },
    ]);
  });

  it('records nothing for a failed sign-in or a token that could not be issued', async () => {
    await call(login('anna'));
    await call(login('berta'));
    state.tokenFails = true;
    expect((await call(login('anna', 'right'))).error).toMatchObject({ message: 'token' });
    expect(state.signIns).toEqual([]);
  });

  it('answers after 1 s when recording hangs', async () => {
    state.signInHangs = true;
    let answer: unknown;
    void loginWithLoginId.run(req(login('anna', 'right'))).then((r) => { answer = r; });
    await vi.advanceTimersByTimeAsync(999);
    expect(state.signIns).toHaveLength(1);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toEqual({ token: 'token-uid-anna' });
  });
});
