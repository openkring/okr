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
  recordMs: 0,
  blockChecks: [] as Record<string, unknown>[],
  blockRecords: [] as Record<string, unknown>[],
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
  BLOCK_RECORD_MS: 1_000,
  decideSignInBlock: async (s: Record<string, unknown>) => {
    state.blockChecks.push(s);
    if (state.blockMs) await new Promise((r) => setTimeout(r, state.blockMs));
    return state.blocked ? {} : undefined;
  },
  recordBlocked: async (s: Record<string, unknown>) => {
    state.blockRecords.push(s);
    if (state.recordMs) await new Promise((r) => { if (state.recordMs !== Infinity) setTimeout(r, state.recordMs); });
  },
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

const FLOOR = 2_000;
const req = (data: Record<string, unknown>) => ({
  data, app: {}, rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7', 'x-firebase-appcheck': 'tok', 'user-agent': 'UA' }, ip: '203.0.113.7' },
}) as never;

/** Runs the callable through its floor; resolves to the value or the error. */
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
  state.recordMs = 0;
  state.blockChecks = [];
  state.blockRecords = [];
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
  const path = `login-throttle/${throttleId('anna')}`;
  beforeEach(() => { state.blocked = true; });

  /** One attempt from the same start: what the caller sees, when, and the throttle doc it leaves. */
  async function attempt(password: string, before?: Record<string, unknown>) {
    vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z'));
    if (before) db.seed(path, before); else db.remove(path);
    const start = Date.now();
    const settled = loginWithLoginId.run(req(login('anna', password)))
      .then((value) => ({ value, at: Date.now() - start }), (error) => ({ error, at: Date.now() - start }));
    await vi.advanceTimersByTimeAsync(10_000);
    return { ...(await settled) as { value?: unknown; error?: { code: string; message: string }; at: number }, throttle: db.dump(path) };
  }

  it.each([
    ['everything is quick', 0, 0, FLOOR],
    ['the record is slow', 0, 900, FLOOR],
    ['the record hangs', 0, Infinity, FLOOR],
    ['the country is slow', 1_500, 900, 2_500],
    ['the country takes almost the whole budget', 2_900, 900, 3_900],
  ])('right and wrong password: same error, same throttle, same time, when %s', async (_name, blockMs, recordMs, at) => {
    Object.assign(state, { blockMs, recordMs });
    const right = await attempt('right');
    expect(right).toMatchObject({ at, error: { code: 'unauthenticated', message: 'Anmeldung nicht erfolgreich' }, throttle: { failures: 1 } });
    expect(await attempt('wrong')).toEqual(right);
    expect(state).toMatchObject({ tokenClaims: [], signIns: [] });
  });

  it('the fifth attempt locks for both alike', async () => {
    const four = { failures: 4, lockedUntil: 0 };
    const right = await attempt('right', four);
    expect(right).toMatchObject({ error: { code: 'resource-exhausted' }, throttle: { failures: 0, lockedUntil: expect.any(Number) } });
    expect(right.throttle?.['lockedUntil']).toBeGreaterThan(0);
    expect(await attempt('wrong', four)).toEqual(right);
  });

  it('a failing throttle answers alike too', async () => {
    state.db = { collection: (n: string) => db.collection(n), runTransaction: () => Promise.reject(new Error('busy')) };
    const right = await attempt('right');
    expect(right).toMatchObject({ at: FLOOR, error: { code: 'unauthenticated' } });
    expect(await attempt('wrong')).toEqual(right);
  });

  it('asks for every known account, records only the right password and counts only the wrong one for the sweep', async () => {
    const who = { uid: 'uid-anna', ip: '203.0.113.7', userAgent: 'UA', method: 'loginId', user: {} };
    await attempt('wrong');
    expect(state.blockChecks).toEqual([who]);
    expect(state.blockRecords).toEqual([]);
    expect(state.counted).toHaveLength(1);
    await attempt('right');
    expect(state.blockRecords).toEqual([who]);
    expect(state.counted).toHaveLength(1);
    await call(login('berta'));
    expect(state.blockChecks).toHaveLength(2);
  });

  it('an account that is not blocked answers at the floor, and at once with the right password', async () => {
    state.blocked = false;
    expect(await attempt('wrong')).toMatchObject({ at: FLOOR, error: { code: 'unauthenticated' } });
    expect(await attempt('right')).toMatchObject({ at: 0, value: { token: 'token-uid-anna' }, throttle: undefined });
    expect(state.blockRecords).toEqual([]);
  });
});

describe('loginWithLoginId: when a failure is answered', () => {
  /** The virtual time at which the call settles, in ms after the start. */
  async function settlesAt(data: Record<string, unknown>): Promise<number> {
    let at = -1;
    const start = Date.now();
    const settled = loginWithLoginId.run(req(data)).then(() => undefined, () => undefined).then(() => { at = Date.now() - start; });
    await vi.advanceTimersByTimeAsync(5_000);
    await settled;
    return at;
  }

  it('every failure answers at the same time, whoever the name belongs to', async () => {
    const at: Record<string, number> = {};
    at['unknown name'] = await settlesAt(login('berta'));
    at['name that breaks the pattern'] = await settlesAt(login('a b!'));
    at['ordinary account, wrong password'] = await settlesAt(login('anna'));
    state.user = { uid: 'uid-anna', data: { tenants: ['scs'], roles: { admin: true } } };
    at['admin, wrong password'] = await settlesAt(login('anna'));
    state.blocked = true;
    at['blocked admin, wrong password'] = await settlesAt(login('anna'));
    at['blocked admin, right password'] = await settlesAt(login('anna', 'right'));
    db.seed(`login-throttle/${throttleId('anna')}`, { failures: 5, lockedUntil: Date.now() + 60_000 });
    at['locked'] = await settlesAt(login('anna', 'right'));
    expect(at).toEqual(Object.fromEntries(Object.keys(at).map((who) => [who, FLOOR])));
  });

  it('a known and an unknown name both answer at the floor, also when the counter hangs', async () => {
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
