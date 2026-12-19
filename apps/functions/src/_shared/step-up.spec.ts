import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  doc: undefined as undefined | Record<string, unknown>,
  reads: 0,
  readFails: false,
  readHangs: false,
  tokens: [] as { uid: string; claims?: object }[],
  logs: [] as unknown[][],
}));

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    collection: (c: string) => ({
      doc: (id: string) => ({
        get: async () => {
          state.reads++;
          if (c !== 'security-counters' || id !== 'stepUp') throw new Error('wrong doc');
          if (state.readFails) throw new Error('down');
          if (state.readHangs) await new Promise(() => undefined);
          return { exists: !!state.doc, data: () => state.doc };
        },
      }),
    }),
  }),
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ createCustomToken: async (uid: string, claims?: object) => { state.tokens.push({ uid, claims }); return 'tok'; } }),
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: (...a: unknown[]) => state.logs.push(a), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
  HttpsError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));
vi.mock('../security/counters', () => ({ hash16: (v: string) => `h(${v})` }));

import { isFreshSignIn, requireFreshSignIn, resetStepUpCache, signInToken, stepUpEnforced } from './step-up';

const now = 1_800_000_000_000;
const at = (ageSec: number) => now / 1000 - ageSec;

describe('isFreshSignIn', () => {
  it.each([
    ['password, 300 s', { auth_time: at(300), firebase: { sign_in_provider: 'password' } }, true],
    ['password, 301 s', { auth_time: at(301), firebase: { sign_in_provider: 'password' } }, false],
    ['passkey claim', { auth_time: at(10), firebase: { sign_in_provider: 'custom' }, authProof: 'passkey' }, true],
    ['password claim', { auth_time: at(10), firebase: { sign_in_provider: 'custom' }, authProof: 'password' }, true],
    ['app switch: custom token without proof', { auth_time: at(1), firebase: { sign_in_provider: 'custom' } }, false],
    ['impersonation', { auth_time: at(1), firebase: { sign_in_provider: 'custom' }, authProof: 'password', impersonatedBy: 'a' }, false],
    ['unknown proof', { auth_time: at(1), firebase: { sign_in_provider: 'custom' }, authProof: 'x' }, false],
    ['no auth_time', { firebase: { sign_in_provider: 'password' } }, false],
    ['auth_time 2 min in the future', { auth_time: at(-120), firebase: { sign_in_provider: 'password' } }, false],
    ['auth_time 60 s in the future', { auth_time: at(-60), firebase: { sign_in_provider: 'password' } }, true],
  ])('%s', (_, token, expected) => expect(isFreshSignIn(token, now)).toBe(expected));

  it('no token is not fresh', () => expect(isFreshSignIn(undefined, now)).toBe(false));
});

const stale = { auth: { uid: 'u1', token: { auth_time: Date.now() / 1000 - 3600, firebase: { sign_in_provider: 'password' } } } };
const fresh = { auth: { uid: 'u1', token: { auth_time: Date.now() / 1000 - 5, firebase: { sign_in_provider: 'password' } } } };

describe('requireFreshSignIn', () => {
  beforeEach(() => { state.doc = undefined; state.reads = 0; state.readFails = false; state.readHangs = false; state.logs = []; resetStepUpCache(); });
  afterEach(() => vi.useRealTimers());

  it('refuses a stale token when enforce is on', async () => {
    state.doc = { enforce: true, at: 'x' };
    await expect(requireFreshSignIn(stale, 'fn')).rejects.toMatchObject({ code: 'failed-precondition', message: 'reauth-required' });
  });

  it('an absent doc passes and logs «would ask» without a clear uid', async () => {
    await expect(requireFreshSignIn(stale, 'myFn')).resolves.toBeUndefined();
    const text = JSON.stringify(state.logs);
    expect(text).toContain('myFn');
    expect(text).toContain('would ask');
    expect(text).not.toContain('"u1"');
  });

  it('enforce: false passes', async () => {
    state.doc = { enforce: false };
    await expect(requireFreshSignIn(stale, 'fn')).resolves.toBeUndefined();
  });

  it('a fresh token passes without a read', async () => {
    state.doc = { enforce: true };
    await requireFreshSignIn(fresh, 'fn');
    expect(state.reads).toBe(0);
  });

  it('two calls within 60 s read once', async () => {
    state.doc = { enforce: true };
    await expect(requireFreshSignIn(stale, 'fn')).rejects.toBeDefined();
    await expect(requireFreshSignIn(stale, 'fn')).rejects.toBeDefined();
    expect(state.reads).toBe(1);
  });

  it('a failed read counts as observe when there is no last value', async () => {
    state.readFails = true;
    await expect(requireFreshSignIn(stale, 'fn')).resolves.toBeUndefined();
  });

  it('a failed read keeps the last value', async () => {
    state.doc = { enforce: true };
    expect(await stepUpEnforced(now)).toBe(true);
    state.readFails = true;
    expect(await stepUpEnforced(now + 61_000)).toBe(true);
    expect(state.reads).toBe(2);
  });

  it('a failed read is tried again after 5 s, not before', async () => {
    state.readFails = true;
    expect(await stepUpEnforced(now)).toBe(false);
    state.readFails = false;
    state.doc = { enforce: true };
    expect(await stepUpEnforced(now + 4_999)).toBe(false);
    expect(state.reads).toBe(1);
    expect(await stepUpEnforced(now + 5_000)).toBe(true);
    expect(await stepUpEnforced(now + 64_999)).toBe(true);
    expect(state.reads).toBe(2);
  });

  it('a timed-out read is tried again after 5 s', async () => {
    vi.useFakeTimers();
    state.readHangs = true;
    const p = stepUpEnforced(now);
    await vi.advanceTimersByTimeAsync(1_500);
    await p;
    state.readHangs = false;
    state.doc = { enforce: true };
    expect(await stepUpEnforced(now + 5_000)).toBe(true);
  });

  it('a hanging read gives up after 1.5 s', async () => {
    vi.useFakeTimers();
    state.readHangs = true;
    const p = stepUpEnforced(now);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await p).toBe(false);
  });
});

describe('signInToken', () => {
  it('carries the proof as a claim', async () => {
    state.tokens = [];
    await signInToken('u1', 'passkey');
    expect(state.tokens).toEqual([{ uid: 'u1', claims: { authProof: 'passkey' } }]);
  });
});
