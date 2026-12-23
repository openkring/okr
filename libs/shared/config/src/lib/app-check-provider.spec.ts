import { deleteApp, initializeApp } from 'firebase/app';
import { CustomProvider, initializeAppCheck, onTokenChanged, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const isNativeMock = vi.hoisted(() => vi.fn(() => false));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: isNativeMock } }));

const initializeMock = vi.hoisted(() => vi.fn());
const nativeGetTokenMock = vi.hoisted(() => vi.fn());
vi.mock('@capacitor-firebase/app-check', () => ({
  FirebaseAppCheck: { initialize: initializeMock, getToken: nativeGetTokenMock },
}));

// Imported after the mocks so the module under test binds to the stubs.
const {
  chooseAppCheckProvider, createNativeTokenSource, getNativeAppCheckToken, isNativeTokenRefreshDue,
  requestNativeAppCheckRefresh, resetNativeAppCheckForTests,
} = await import('./app-check-provider');

const OPTIONS = { recaptchaEnterpriseKey: 'site-key', debugToken: 'fixed-debug-token' };

describe('chooseAppCheckProvider', () => {
  afterEach(() => isNativeMock.mockReturnValue(false));

  it('web production: reCAPTCHA Enterprise, no debug token', () => {
    const choice = chooseAppCheckProvider({ ...OPTIONS, production: true });
    expect(choice.platform).toBe('web');
    expect(choice.provider).toBeInstanceOf(ReCaptchaEnterpriseProvider);
    expect(choice.webDebugToken).toBeUndefined();
  });

  it('web dev: keeps the fixed debug token from the environment', () => {
    const choice = chooseAppCheckProvider({ ...OPTIONS, production: false });
    expect(choice.provider).toBeInstanceOf(ReCaptchaEnterpriseProvider);
    expect(choice.webDebugToken).toBe('fixed-debug-token');
  });

  it('web dev without a fixed token falls back to true (print-and-register flow)', () => {
    const choice = chooseAppCheckProvider({ recaptchaEnterpriseKey: 'site-key', production: false });
    expect(choice.webDebugToken).toBe(true);
  });

  // A JS debug token makes the SDK skip the provider, so native attestation would never run.
  it('native dev → no web debug token, custom provider', () => {
    isNativeMock.mockReturnValue(true);
    const choice = chooseAppCheckProvider({ ...OPTIONS, production: false });
    expect(choice.platform).toBe('native');
    expect(choice.provider).toBeInstanceOf(CustomProvider);
    expect(choice.webDebugToken).toBeUndefined();
  });

  it('native production → custom provider, no web debug token', () => {
    isNativeMock.mockReturnValue(true);
    const choice = chooseAppCheckProvider({ ...OPTIONS, production: true });
    expect(choice.provider).toBeInstanceOf(CustomProvider);
    expect(choice.webDebugToken).toBeUndefined();
  });
});

describe('getNativeAppCheckToken', () => {
  beforeEach(() => {
    resetNativeAppCheckForTests();
    initializeMock.mockReset().mockResolvedValue(undefined);
    nativeGetTokenMock.mockReset().mockResolvedValue({ token: 'jwt', expireTimeMillis: 1_000 });
  });

  afterEach(() => vi.useRealTimers());

  it('initializes once, even for concurrent first calls', async () => {
    await Promise.all([getNativeAppCheckToken(true), getNativeAppCheckToken(true)]);
    await getNativeAppCheckToken(true);
    expect(initializeMock).toHaveBeenCalledTimes(1);
    expect(initializeMock).toHaveBeenCalledWith({ debugToken: true, isTokenAutoRefreshEnabled: true });
    expect(nativeGetTokenMock).toHaveBeenCalledTimes(3);
  });

  it('passes the native expiry through', async () => {
    await expect(getNativeAppCheckToken(false)).resolves.toEqual({ token: 'jwt', expireTimeMillis: 1_000 });
    expect(initializeMock).toHaveBeenCalledWith({ debugToken: false, isTokenAutoRefreshEnabled: true });
  });

  it('missing expiry → now + 30 minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-12T10:00:00Z'));
    nativeGetTokenMock.mockResolvedValue({ token: 'jwt' });
    const result = await getNativeAppCheckToken(true);
    expect(result.expireTimeMillis).toBe(Date.parse('2026-10-12T10:30:00Z'));
  });

  // The JS SDK calls the provider without a force flag; a denial recovery requests one out of band.
  it('a requested refresh forces only the next native token request', async () => {
    requestNativeAppCheckRefresh();
    await getNativeAppCheckToken(true);
    await getNativeAppCheckToken(true);
    expect(nativeGetTokenMock).toHaveBeenNthCalledWith(1, { forceRefresh: true });
    expect(nativeGetTokenMock).toHaveBeenNthCalledWith(2, { forceRefresh: false });
  });

  it('initialize failure is retried on the next call', async () => {
    initializeMock.mockRejectedValueOnce(new Error('no google-services.json'));
    await expect(getNativeAppCheckToken(true)).rejects.toThrow('no google-services.json');
    await expect(getNativeAppCheckToken(true)).resolves.toEqual({ token: 'jwt', expireTimeMillis: 1_000 });
    expect(initializeMock).toHaveBeenCalledTimes(2);
  });
});

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-23T20:00:00Z');

/** A token as the native SDK returns it, issued `ageMinutes` before `now`. */
function nativeToken(ageMinutes: number, ttlMinutes = 24 * 60, now = NOW): { token: string; expireTimeMillis: number } {
  const iat = Math.floor((now - ageMinutes * MINUTE) / 1000);
  const exp = iat + ttlMinutes * 60;
  const part = (value: object): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { token: `${part({ alg: 'none' })}.${part({ iat, exp })}.sig`, expireTimeMillis: exp * 1000 };
}

describe('isNativeTokenRefreshDue', () => {
  it.each([
    { age: 0, ttl: 60, due: false },
    { age: 34, ttl: 60, due: false },
    { age: 35, ttl: 60, due: true },
    { age: 12 * 60, ttl: 24 * 60, due: false },
    { age: 12 * 60 + 5, ttl: 24 * 60, due: true },
  ])('$age min old of $ttl min → $due (the JS SDK schedule: half the lifetime + 5 min)', ({ age, ttl, due }) => {
    expect(isNativeTokenRefreshDue(nativeToken(age, ttl), NOW)).toBe(due);
  });

  it('a token without a readable issue time counts as issued now, as in the JS SDK', () => {
    expect(isNativeTokenRefreshDue({ token: 'opaque', expireTimeMillis: NOW + 60 * MINUTE }, NOW)).toBe(false);
    expect(isNativeTokenRefreshDue({ token: 'opaque', expireTimeMillis: NOW + 4 * MINUTE }, NOW)).toBe(true);
  });
});

describe('createNativeTokenSource', () => {
  const old = nativeToken(13 * 60);
  const fresh = nativeToken(0);

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    resetNativeAppCheckForTests();
    initializeMock.mockReset().mockResolvedValue(undefined);
    nativeGetTokenMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps using the native cache while the token is young', async () => {
    nativeGetTokenMock.mockResolvedValue(fresh);
    await expect(createNativeTokenSource(false)()).resolves.toEqual(fresh);
    expect(nativeGetTokenMock).toHaveBeenCalledTimes(1);
    expect(nativeGetTokenMock).toHaveBeenCalledWith({ forceRefresh: false });
  });

  it('renews a cached token the JS SDK already considers due', async () => {
    nativeGetTokenMock.mockImplementation(async ({ forceRefresh }) => (forceRefresh ? fresh : old));
    await expect(createNativeTokenSource(false)()).resolves.toEqual(fresh);
  });

  it('failed renewal: hands out the still valid token once, then rejects so the JS SDK backs off', async () => {
    nativeGetTokenMock.mockImplementation(async ({ forceRefresh }) => {
      if (forceRefresh) throw new Error('offline');
      return old;
    });
    const source = createNativeTokenSource(false);
    await expect(source()).resolves.toEqual(old);
    await expect(source()).rejects.toThrow();
    // A second Firebase app (portal, another tenant) has not seen the token yet and must get it.
    await expect(createNativeTokenSource(false)()).resolves.toEqual(old);
    expect(nativeGetTokenMock.mock.calls.filter(([o]) => o.forceRefresh)).toHaveLength(1);
  });

  it('attests again after the pause', async () => {
    nativeGetTokenMock.mockImplementation(async ({ forceRefresh }) => {
      if (forceRefresh) throw new Error('offline');
      return old;
    });
    const source = createNativeTokenSource(false);
    await source();
    vi.setSystemTime(NOW + 5 * MINUTE);
    nativeGetTokenMock.mockImplementation(async ({ forceRefresh }) => (forceRefresh ? fresh : old));
    await expect(source()).resolves.toEqual(fresh);
  });
});

// The regression itself, against the real Firebase SDK: its refresher re-asks without any delay as
// long as it is handed a token past half its lifetime (thousands of calls per second, each one an
// IndexedDB write — the hot iPad of 2026-12-23).
describe('native provider inside the Firebase JS SDK', () => {
  it.each(['renewal works', 'renewal fails', 'device clock is wrong'])('does not spin on an old token: %s', async (scenario) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    resetNativeAppCheckForTests();
    isNativeMock.mockReturnValue(true);
    initializeMock.mockReset().mockResolvedValue(undefined);
    let cached = nativeToken(13 * 60, 24 * 60, Date.now());
    nativeGetTokenMock.mockReset().mockImplementation(async ({ forceRefresh }) => {
      if (forceRefresh && scenario === 'renewal fails') throw new Error('offline');
      if (forceRefresh) cached = nativeToken(scenario === 'renewal works' ? 0 : 14 * 60, 24 * 60, Date.now());
      return cached;
    });
    const app = initializeApp({ apiKey: 'x', appId: 'x', projectId: 'x' }, `spin-${scenario}`);
    const { provider } = chooseAppCheckProvider({ ...OPTIONS, production: true });
    const unsubscribe = onTokenChanged(initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true }), () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 500));
    unsubscribe();
    await deleteApp(app);
    isNativeMock.mockReturnValue(false);
    const calls = nativeGetTokenMock.mock.calls.length;
    vi.restoreAllMocks();
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(4);
  });
});
