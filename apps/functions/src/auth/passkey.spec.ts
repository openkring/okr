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
  disabled: false,
  /** Auth answers with an outage */
  authDown: false,
  verified: true,
  recorded: [] as Record<string, unknown>[],
  blocked: false,
  blockChecks: [] as Record<string, unknown>[],
}));

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ getUser: async () => { if (state.authDown) throw Object.assign(new Error('down'), { code: 'auth/internal-error' }); return { disabled: state.disabled }; }, createCustomToken: async (uid: string, claims?: object) => { state.tokenClaims.push(claims); return `token-${uid}`; } }),
}));
vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyAuthenticationResponse: async () => ({ verified: state.verified, authenticationInfo: { newCounter: 1 } }),
}));
vi.mock('../security/sign-in-check', () => ({
  RECORD_SIGN_IN_MS: 1_000,
  recordSignIn: async (s: Record<string, unknown>) => {
    state.signIns.push(s);
    if (state.signInHangs) await new Promise(() => undefined);
  },
}));
vi.mock('../security/sign-in-block', () => ({
  isSignInBlocked: async (s: Record<string, unknown>) => { state.blockChecks.push(s); return state.blocked; },
}));
// the recording of the activities is tested in step-up.spec.ts
vi.mock('../security/activity-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/activity-check')>()),
  boundedGeo: async () => ({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' }),
  checkActivity: async (a: Record<string, unknown>) => { state.recorded.push(a); },
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@okr/shared-util-functions', () => ({ checkAppCheckToken: () => undefined, getCallerContext: async () => ({ tenantId: 'scs' }) }));
vi.mock('./login-id', () => ({ tenantAppDomain: async () => 'app.tenant.example' }));
vi.mock('../security/counters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/counters')>()),
  countAttempt: async (a: Record<string, unknown>) => {
    state.counted.push(a);
    if (state.hang) await new Promise(() => undefined);
  },
}));

import { resetStepUpCache } from '../_shared/step-up';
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
  state.tokenClaims = [];
  state.disabled = false;
  state.authDown = false;
  state.verified = true;
  state.recorded = [];
  state.blocked = false;
  state.blockChecks = [];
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

  it('a blocked sign-in gets the answer of a refused passkey at the floor: no token, nothing counted or recorded', async () => {
    state.blocked = true;
    const start = Date.now();
    const settled = passkey.run(req('c1')).then(() => undefined, (error) => ({ at: Date.now() - start, error }));
    await vi.advanceTimersByTimeAsync(5_000);
    const blocked = await settled;
    expect(state).toMatchObject({ tokenClaims: [], signIns: [], counted: [] });
    expect(state.blockChecks).toEqual([{ uid: 'u1', ip: '203.0.113.7', userAgent: 'UA', method: 'passkey', user: { tenants: ['scs'] } }]);
    const refused = await call();
    expect(blocked).toEqual({ at: FLOOR, error: refused.error });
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

describe('passkey step-up', () => {
  const NOW = new Date('2026-12-14T10:15:00.000Z');
  const RP = 'app.tenant.example';
  const pk = (over: Record<string, unknown> = {}) => ({ uid: 'u1', rpId: RP, tenants: ['scs'], publicKey: 'AQ', counter: 0, transports: ['internal'], lastUsedAt: '', ...over });
  const challenge = (over: Record<string, unknown> = {}) => ({
    purpose: 'stepUp', challenge: 'x', rpId: RP, origin: `https://${RP}`, tenantId: 'scs', uid: 'u1', expiresAt: Date.now() + 300_000, ...over,
  });
  const request = (data: Record<string, unknown>, auth: object | undefined = { uid: 'u1', token: {} }) => ({
    data, auth, app: {}, rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'UA' }, ip: '203.0.113.7' },
  }) as never;
  const verify = (challengeId = 'c1', id = 'cred', response: object = {}) => ({ op: 'stepUpVerify', challengeId, response: { id, response } });
  /** Settles a call; `at` is the virtual time it took. */
  async function settle(r: never): Promise<{ at: number; value?: unknown; error?: { code: string; message: string } }> {
    const start = Date.now();
    const settled = passkey.run(r).then((value) => ({ at: Date.now() - start, value }), (error) => ({ at: Date.now() - start, error }));
    await vi.advanceTimersByTimeAsync(5_000);
    return settled;
  }
  const limitCount = (): unknown => db.ids('_rateLimits').map((id) => db.dump(`_rateLimits/${id}`)?.['count'])[0];

  beforeEach(() => {
    vi.setSystemTime(NOW);
    db.seed('users/u1', { tenants: ['scs'] });
    db.seed('users/u2', { tenants: ['scs'] });
    db.seed('passkeys/cred', pk());
    db.seed('passkeys/foreign', pk({ uid: 'u2' }));
    db.seed('webauthn-challenges/c1', challenge());
  });

  describe('stepUpOptions', () => {
    const options = (over: Record<string, unknown> = {}) => ({ op: 'stepUpOptions', tenantId: 'scs', rpId: RP, origin: `https://${RP}`, ...over });

    it('offers only the own passkeys of this app and binds the challenge to the caller', async () => {
      db.seed('passkeys/otherApp', pk({ rpId: 'app.other.example' }));
      const { value } = await settle(request(options()));
      const r = value as { challengeId: string; options: { allowCredentials: { id: string }[]; userVerification: string } };
      expect(r.options.allowCredentials.map((c) => c.id)).toEqual(['cred']);
      expect(r.options.userVerification).toBe('required');
      expect(db.dump(`webauthn-challenges/${r.challengeId}`)).toMatchObject({ purpose: 'stepUp', uid: 'u1', tenantId: 'scs', rpId: RP });
    });

    it('without a passkey it answers failed-precondition instead of an open picker', async () => {
      db.remove('passkeys/cred');
      expect((await settle(request(options()))).error).toMatchObject({ code: 'failed-precondition', message: 'no-passkey' });
    });

    it('refuses a tenant that is not the caller\'s', async () => {
      expect((await settle(request(options({ tenantId: 'gss' })))).error).toMatchObject({ code: 'permission-denied' });
    });
  });

  it.each(['stepUpOptions', 'stepUpVerify'])('%s refuses a signed-out and an impersonated caller', async (op) => {
    const data = { ...verify(), tenantId: 'scs', rpId: RP, origin: `https://${RP}`, op };
    const signedOut = { data, app: {}, rawRequest: { headers: {}, ip: '203.0.113.7' } } as never;
    expect((await settle(signedOut)).error).toMatchObject({ code: 'unauthenticated' });
    expect((await settle(request(data, { uid: 'u1', token: { impersonatedBy: 'admin' } }))).error).toMatchObject({ code: 'permission-denied' });
    expect(state.recorded).toEqual([]);
    expect(db.ids('webauthn-challenges')).toEqual(['c1']);
  });

  it('the own passkey gives a token with the proof, moves the counter and uses no attempt', async () => {
    const { value } = await settle(request(verify()));
    expect(value).toEqual({ token: 'token-u1' });
    expect(state.tokenClaims).toEqual([{ authProof: 'passkey' }]);
    expect(db.dump('passkeys/cred')).toMatchObject({ counter: 1, lastUsedAt: expect.stringMatching(/^20261214/) });
    expect(state.recorded).toEqual([expect.objectContaining({ type: 'stepUp', uid: 'u1', authMethod: 'passkey', functionName: 'passkey' })]);
    expect(state.blockChecks).toEqual([]); // signed in already: no block by country
    expect(state.signIns).toEqual([]);
    expect(limitCount()).toBe(0);
  });

  it('a passkey of another person fails for the caller and leaves that passkey alone', async () => {
    const { at, error } = await settle(request(verify('c1', 'foreign')));
    expect(error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
    expect(at).toBeGreaterThanOrEqual(FLOOR);
    expect(state.recorded).toEqual([expect.objectContaining({ type: 'stepUpFailed', uid: 'u1', authMethod: 'passkey' })]);
    expect(state.counted).toEqual([{ kind: 'loginFailed', account: 'u1', known: true, ip: '203.0.113.7', loginName: '' }]);
    expect(state.tokenClaims).toEqual([]);
    expect(db.dump('passkeys/foreign')).toMatchObject({ counter: 0, lastUsedAt: '' });
    expect(limitCount()).toBe(1);
  });

  it.each([
    ['issued for a login', { purpose: 'login', uid: undefined }], ['issued for a registration', { purpose: 'register' }],
    ['of another person', { uid: 'u2' }], ['that expired', { expiresAt: NOW.getTime() - 1 }],
  ])('a challenge %s is refused', async (_name, over) => {
    const c = Object.fromEntries(Object.entries(challenge(over)).filter(([, v]) => v !== undefined));
    db.seed('webauthn-challenges/c1', c);
    expect((await settle(request(verify()))).error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
    expect(state.tokenClaims).toEqual([]);
  });

  it('a used challenge is refused', async () => {
    expect((await settle(request(verify()))).value).toEqual({ token: 'token-u1' });
    expect((await settle(request(verify()))).error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
    expect(state.tokenClaims).toHaveLength(1);
  });

  it('a challenge of a step-up does not sign anybody in', async () => {
    expect((await settle(req('c1'))).error).toMatchObject({ code: 'unauthenticated', message: 'Anmeldung nicht erfolgreich' });
    expect(state.tokenClaims).toEqual([]);
  });

  it.each([
    ['an assertion that does not verify', () => { state.verified = false; }, {}],
    ['a disabled account', () => { state.disabled = true; }, {}],
    ['a malformed user handle', () => undefined, { userHandle: 5 }],
    ['the user handle of another person', () => undefined, { userHandle: 'dTI' }],
  ])('%s counts as a failure and gives no token', async (_name, arrange, response) => {
    arrange();
    expect((await settle(request(verify('c1', 'cred', response)))).error).toMatchObject({ code: 'unauthenticated', message: 'step-up-failed' });
    expect(state.recorded).toEqual([expect.objectContaining({ type: 'stepUpFailed' })]);
    expect(state.tokenClaims).toEqual([]);
    expect(limitCount()).toBe(1);
  });

  it('an outage answers unavailable and is no failure', async () => {
    state.authDown = true;
    const { at, error } = await settle(request(verify()));
    expect(error).toMatchObject({ code: 'unavailable' });
    expect(at).toBeGreaterThanOrEqual(FLOOR);
    expect(state.recorded).toEqual([]);
    expect(state.counted).toEqual([]);
    expect(limitCount()).toBe(0);
  });

  it('the sixth attempt is refused without a look at the challenge', async () => {
    for (let i = 0; i < 5; i++) await settle(request(verify('nope')));
    state.recorded = [];
    const { at, error } = await settle(request(verify()));
    expect(error).toMatchObject({ code: 'resource-exhausted' });
    expect(at).toBeGreaterThanOrEqual(FLOOR);
    expect(db.ids('webauthn-challenges')).toEqual(['c1']);
    expect(state.recorded).toEqual([]);
  });
});

describe('passkey registerOptions: the step-up', () => {
  const NOW = new Date('2026-12-19T10:00:00.000Z');
  const options = (ageSeconds: number, tenantId = 'scs') => passkey.run({
    data: { op: 'registerOptions', tenantId, rpId: 'app.tenant.example', origin: 'https://app.tenant.example' },
    auth: { uid: 'u1', token: { auth_time: NOW.getTime() / 1000 - ageSeconds, firebase: { sign_in_provider: 'password' } } },
    app: {}, rawRequest: { headers: {}, ip: '203.0.113.7' },
  } as never);
  beforeEach(() => {
    vi.setSystemTime(NOW);
    resetStepUpCache();
    db.seed('security-counters/stepUp', { enforce: true });
    db.seed('app-config/scs', { appName: 'SCS', appDomain: 'app.tenant.example' });
    db.seed('users/u1', { tenants: ['scs'], loginEmail: 'a@example.ch' });
  });
  afterEach(() => resetStepUpCache());

  it('refuses a stale sign-in and stores no challenge', async () => {
    await expect(options(3600)).rejects.toMatchObject({ code: 'failed-precondition', message: 'reauth-required' });
    expect(db.ids('webauthn-challenges')).toEqual([]);
  });

  it('answers a fresh one', async () => {
    await expect(options(10)).resolves.toMatchObject({ challengeId: expect.any(String) });
    expect(db.ids('webauthn-challenges')).toHaveLength(1);
  });

  it('a foreign tenant stays permission-denied', async () => {
    await expect(options(3600, 'kwa')).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
