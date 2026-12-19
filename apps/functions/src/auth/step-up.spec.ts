import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigCollection, SecurityActivityCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import { FakeFirestore } from '../security/testing/firestore-fake';

// Drives the callable with `.run(req)` down to the stored activities and events. Replaced are only the
// edges: Firestore (in memory), Auth, the Firebase password endpoint (fetch), geo, push and the denial counter.
const state = vi.hoisted(() => ({
  db: undefined as unknown,
  email: 'anna@example.ch' as string | undefined,
  disabled: false,
  password: 'right',
  /** what the password endpoint answers instead of a verdict */
  endpointError: '',
  fetches: [] as { url: string; body: Record<string, unknown> }[],
  tokens: [] as { uid: string; claims?: object }[],
  counted: [] as Record<string, unknown>[],
  txFails: false,
}));

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: async () => ({ email: state.email, disabled: state.disabled }),
    createCustomToken: async (uid: string, claims?: object) => { state.tokens.push({ uid, claims }); return `token-${uid}`; },
  }),
}));
vi.mock('firebase-functions/params', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/params')>()),
  defineSecret: () => ({ value: () => 'key' }),
}));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
vi.mock('../security/geo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/geo')>()),
  geoLookup: async () => ({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' }),
}));
vi.mock('../security/operator-push', () => ({ notifyOperators: async () => true }));
vi.mock('../security/denials', () => ({ recordDenial: async () => undefined }));
vi.mock('../security/counters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/counters')>()),
  countAttempt: async (a: Record<string, unknown>) => { state.counted.push(a); },
}));

import { stepUp } from './step-up';

const FLOOR = 900;
const NOW = new Date('2026-12-14T10:15:00.000Z');
const SECRET = 'wrong-secret-password';

const req = (data: unknown, auth: object | null = { uid: 'u1', token: {} }) => ({
  data, ...(auth ? { auth } : {}), app: {},
  rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'UA', 'x-firebase-appcheck': 'ac' }, ip: '203.0.113.7' },
}) as never;

let db: FakeFirestore;
const docs = (collection: string): Record<string, unknown>[] => db.ids(collection).map((id) => db.dump(`${collection}/${id}`) ?? {});
const activities = (): Record<string, unknown>[] => docs(SecurityActivityCollection);
const events = (): Record<string, unknown>[] => docs(SecurityEventCollection);
const limitCount = (): unknown => docs('_rateLimits')[0]?.['count'];

/** Settles a call; `at` is the virtual time it took. */
async function call(data: unknown = { password: 'right' }, auth?: object | null): Promise<{ at: number; value?: unknown; error?: { code: string; message: string } }> {
  const start = Date.now();
  const settled = stepUp.run(req(data, auth)).then((value) => ({ at: Date.now() - start, value }), (error) => ({ at: Date.now() - start, error }));
  await vi.advanceTimersByTimeAsync(5_000);
  return settled;
}
const fail = () => call({ password: SECRET });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  db = new FakeFirestore();
  state.db = {
    collection: (n: string) => db.collection(n),
    runTransaction: (fn: never) => (state.txFails ? Promise.reject(new Error('firestore down')) : db.runTransaction(fn)),
  };
  Object.assign(state, {
    email: 'anna@example.ch', disabled: false, endpointError: '', fetches: [], tokens: [], counted: [], txFails: false,
  });
  for (const f of Object.values(log)) f.mockReset();
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    state.fetches.push({ url, body });
    if (state.endpointError === 'network') throw new Error('network');
    if (state.endpointError) return { ok: false, status: 400, json: async () => ({ error: { message: state.endpointError } }) };
    return body['password'] === state.password
      ? { ok: true, status: 200, json: async () => ({}) }
      : { ok: false, status: 400, json: async () => ({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }) };
  });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', loginEmail: 'anna@example.ch', roles: { registered: true } });
  db.seed(`${AppConfigCollection}/scs`, { appDomain: 'app.tenant.example' });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('stepUp', () => {
  it('the right password gives a token with the proof and records stepUp', async () => {
    const { value } = await call();
    expect(value).toEqual({ token: 'token-u1' });
    expect(state.tokens).toEqual([{ uid: 'u1', claims: { authProof: 'password' } }]);
    expect(activities()).toEqual([expect.objectContaining({
      type: 'stepUp', uid: 'u1', personKey: 'p1', tenants: ['scs'], authMethod: 'password', functionName: 'stepUp', ip: '203.0.113.7', country: 'CH', userAgent: 'UA',
    })]);
    expect(events()).toEqual([]);
    expect(state.counted).toEqual([]);
  });

  it('an admin in a country the tenant blocks may still confirm: the person is signed in already', async () => {
    db.seed(`${UserCollection}/u1`, { tenants: ['scs'], loginEmail: 'anna@example.ch', roles: { admin: true } });
    db.seed(`${AppConfigCollection}/scs`, { appDomain: 'app.tenant.example', security: { blockForeignSignIn: true, allowedCountries: ['DE'] } });
    expect((await call()).value).toEqual({ token: 'token-u1' });
    expect(events()).toEqual([]);
  });

  it('checks the password of the own account, whatever email the request names', async () => {
    await call({ password: 'right', email: 'other@example.ch' });
    expect(state.fetches.map((f) => f.body['email'])).toEqual(['anna@example.ch']);
  });

  it('a wrong password is refused after 900 ms, recorded and counted once', async () => {
    const { at, error } = await fail();
    expect(error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
    expect(at).toBe(FLOOR);
    expect(activities()).toEqual([expect.objectContaining({ type: 'stepUpFailed', uid: 'u1', authMethod: 'password' })]);
    expect(state.counted).toEqual([{ kind: 'loginFailed', account: 'u1', known: true, ip: '203.0.113.7', loginName: '' }]);
    expect(state.tokens).toEqual([]);
    expect(events()).toEqual([]);
  });

  it('the third failure raises one event, further ones raise its count', async () => {
    await fail();
    await fail();
    expect(events()).toEqual([]);
    await fail();
    expect(events()).toEqual([expect.objectContaining({ type: 'stepUpFailed', uid: 'u1', rules: ['stepUpFailBurst'], score: 60, count: 1 })]);
    await fail();
    await fail();
    expect(events()).toEqual([expect.objectContaining({ type: 'stepUpFailed', count: 3 })]);
  });

  it('a burst across the full hour stays one event', async () => {
    vi.setSystemTime(new Date('2026-12-14T10:58:00.000Z'));
    for (let i = 0; i < 3; i++) await fail();
    vi.setSystemTime(new Date('2026-12-14T11:01:00.000Z'));
    for (let i = 0; i < 2; i++) await fail();
    expect(events()).toEqual([expect.objectContaining({ count: 3 })]);
  });

  it('three failures at the same time raise the event too', async () => {
    const start = Promise.all([0, 1, 2].map(() => stepUp.run(req({ password: SECRET })).catch(() => undefined)));
    await vi.advanceTimersByTimeAsync(5_000);
    await start;
    expect(activities()).toHaveLength(3);
    expect(events()).toHaveLength(1);
  });

  it('failures further apart than 15 minutes raise nothing', async () => {
    for (const time of ['10:00', '10:08', '10:16']) {
      vi.setSystemTime(new Date(`2026-12-14T${time}:00.000Z`));
      await fail();
    }
    expect(activities()).toHaveLength(3);
    expect(events()).toEqual([]);
  });

  it('the sixth attempt is refused without a password check and is no further failure', async () => {
    for (let i = 0; i < 5; i++) await fail();
    state.fetches = [];
    const { at, error } = await call();
    expect(error).toMatchObject({ code: 'resource-exhausted' });
    expect(at).toBe(FLOOR);
    expect(state.fetches).toEqual([]);
    expect(activities()).toHaveLength(5);
    expect(state.counted).toHaveLength(5);
    vi.setSystemTime(new Date(NOW.getTime() + 16 * 60_000));
    expect((await call()).value).toEqual({ token: 'token-u1' });
  });

  it('of eight parallel wrong passwords exactly five are checked', async () => {
    // the server locks; the fake retries instead and would give up after 5 rounds, before the limit answers
    state.db = { collection: (n: string) => db.collection(n), runTransaction: (fn: never) => db.runTransaction(fn, { maxAttempts: 20 }) };
    const all = Promise.all(Array.from({ length: 8 }, () =>
      stepUp.run(req({ password: SECRET })).then(() => 'ok', (error: { code: string }) => error.code)));
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await all).sort()).toEqual([...Array(3).fill('resource-exhausted'), ...Array(5).fill('unauthenticated')]);
    expect(state.fetches).toHaveLength(5);
    expect(activities()).toHaveLength(5);
  });

  it('successes use no attempt', async () => {
    for (let i = 0; i < 7; i++) expect((await call()).value).toEqual({ token: 'token-u1' });
    expect(limitCount()).toBe(0);
  });

  it.each(['network', 'API_KEY_INVALID'])('an outage of the check (%s) answers unavailable and counts nothing', async (endpointError) => {
    state.endpointError = endpointError;
    const { at, error } = await call();
    expect(error).toMatchObject({ code: 'unavailable' });
    expect(at).toBe(FLOOR);
    expect(activities()).toEqual([]);
    expect(state.counted).toEqual([]);
    expect(limitCount()).toBe(0);
  });

  it('Firebase refusing to check answers resource-exhausted and is no failure, but the sweep learns that it was us', async () => {
    state.endpointError = 'TOO_MANY_ATTEMPTS_TRY_LATER : x';
    const { at, error } = await call();
    expect(error).toMatchObject({ code: 'resource-exhausted' });
    expect(at).toBe(FLOOR);
    expect(activities()).toEqual([]);
    expect(limitCount()).toBe(0);
    expect(state.counted).toEqual([{ kind: 'loginFailed', account: 'u1', known: true, ip: '203.0.113.7', loginName: '' }]);
  });

  it('checks no password when the limit cannot be read', async () => {
    state.txFails = true;
    expect((await call()).error).toMatchObject({ code: 'unavailable' });
    expect(state.fetches).toEqual([]);
  });

  it('refuses a signed-out and an impersonated caller', async () => {
    expect((await call(undefined, null)).error).toMatchObject({ code: 'unauthenticated' });
    expect((await call(undefined, { uid: 'u1', token: { impersonatedBy: 'admin' } })).error).toMatchObject({ code: 'permission-denied' });
    expect(state.fetches).toEqual([]);
    expect(activities()).toEqual([]);
  });

  it.each([undefined, {}, { password: '' }, { password: 5 }])('without a password (%j) it is an invalid argument and uses no attempt', async (data) => {
    expect((await call(data ?? null)).error).toMatchObject({ code: 'invalid-argument' });
    expect(limitCount()).toBeUndefined();
  });

  it('an account without an email answers failed-precondition, not reauth-required', async () => {
    state.email = undefined;
    expect((await call()).error).toMatchObject({ code: 'failed-precondition', message: 'no-email' });
    expect(activities()).toEqual([]);
    expect(limitCount()).toBe(0);
  });

  it('a disabled account gets no token, not even with the right password', async () => {
    state.disabled = true;
    expect((await call()).error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
    expect(state.tokens).toEqual([]);
  });

  it('never logs the password, the uid or the address', async () => {
    await fail();
    state.endpointError = 'network';
    await fail();
    const logged = JSON.stringify(Object.values(log).map((f) => f.mock.calls));
    expect(logged).not.toMatch(new RegExp(`${SECRET}|u1|anna|203\\.0`));
    expect(JSON.stringify([activities(), events()])).not.toContain(SECRET);
  });
});

describe('recording', () => {
  const failRecording = (work: () => Promise<never>): void => {
    const inner = state.db as { collection: (n: string) => { doc: (id?: string) => object } };
    const collection = inner.collection;
    inner.collection = (n) => {
      const ref = collection(n);
      if (n !== SecurityActivityCollection) return ref;
      return Object.assign(Object.create(ref) as typeof ref, { doc: () => ({ id: 'x', set: work, create: work }) });
    };
  };

  it('a record that hangs holds the answer up for at most 1 s', async () => {
    failRecording(() => new Promise<never>(() => undefined));
    const ok = await call();
    expect(ok).toEqual({ at: 1_000, value: { token: 'token-u1' } });
    const refused = await fail();
    expect(refused.error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
    expect(refused.at).toBe(1_000);
  });

  it('a record that fails changes no answer', async () => {
    failRecording(() => Promise.reject(new Error('down')));
    expect((await call()).value).toEqual({ token: 'token-u1' });
    expect((await fail()).error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
  });
});
