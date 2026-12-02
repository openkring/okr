import { describe, expect, it } from 'vitest';

import { readOrUnreadable, refusing, RemoteRefusedError, RemoteUnavailableError } from './remote-adapter';
import { bootstrapIdToken, callableUrl, httpsMint, MintHealth, mintUrl, parseMintResponse, redeemLoginCode, refreshIdToken, storedAuthUser, trackMint } from './firebase';

const CFG = { apiKey: 'k', authDomain: 'd', projectId: 'demo', storageBucket: 'b', appId: 'a' };

describe('mintUrl', () => {
  it('targets the europe-west6 callable', () => {
    expect(mintUrl(CFG)).toBe('https://europe-west6-demo.cloudfunctions.net/mintFileSyncAppCheckToken');
  });

  it('targets the functions emulator when configured', () => {
    expect(mintUrl({ ...CFG, emulator: { functions: '127.0.0.1:8713' } })).toBe('http://127.0.0.1:8713/demo/europe-west6/mintFileSyncAppCheckToken');
  });
});

describe('parseMintResponse', () => {
  it('returns the App Check token of a callable result', () => {
    expect(parseMintResponse({ result: { token: 't', expireTimeMillis: 123 } })).toEqual({ token: 't', expireTimeMillis: 123 });
  });

  it('throws with the callable status on an error result', () => {
    expect(() => parseMintResponse({ error: { status: 'RESOURCE_EXHAUSTED', message: 'limit' } })).toThrow(/RESOURCE_EXHAUSTED/);
  });

  it('throws on a malformed result', () => {
    expect(() => parseMintResponse({ result: { token: 1 } })).toThrow();
    expect(() => parseMintResponse(null)).toThrow();
  });
});

const denied = () => Promise.reject(Object.assign(new Error('raw'), { code: 'permission-denied' }));
const TOKEN = { token: 't', expireTimeMillis: 1 };

describe('App Check outage (MintHealth)', () => {
  it('is healthy before the first mint (and for sessions without App Check)', () => {
    expect(new MintHealth().healthy()).toBe(true);
  });

  it('after a failed mint, a denied read is RemoteUnavailableError, not unreadable', async () => {
    const health = new MintHealth();
    await expect(trackMint(health, () => Promise.reject(new Error('not deployed')))).rejects.toThrow('not deployed');
    expect(health.healthy()).toBe(false);
    expect(health.failure()?.error.message).toBe('not deployed');
    await expect(readOrUnreadable(denied, () => health.healthy())).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('after a failed mint, a denied write is RemoteUnavailableError, not RemoteRefusedError', async () => {
    const health = new MintHealth();
    await trackMint(health, () => Promise.reject(new Error('disabled'))).catch(() => undefined);
    const error = await refusing(denied, () => health.healthy()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RemoteUnavailableError);
    expect(error).not.toBeInstanceOf(RemoteRefusedError);
  });

  it('after a successful mint, the normal mapping applies again', async () => {
    const health = new MintHealth();
    await trackMint(health, () => Promise.reject(new Error('offline'))).catch(() => undefined);
    await expect(trackMint(health, async () => TOKEN)).resolves.toEqual(TOKEN);
    expect(health.healthy()).toBe(true);
    await expect(readOrUnreadable(denied, () => health.healthy())).resolves.toBe('unreadable');
    await expect(refusing(denied, () => health.healthy())).rejects.toBeInstanceOf(RemoteRefusedError);
  });
});

describe('httpsMint', () => {
  it('posts the ID token with a timeout signal and returns the token', async () => {
    let seen: RequestInit | undefined;
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seen = init;
      return new Response(JSON.stringify({ result: TOKEN }));
    }) as unknown as typeof fetch;
    await expect(httpsMint(CFG, { fetchFn })('id-token')).resolves.toEqual(TOKEN);
    expect((seen?.headers as Record<string, string>)['Authorization']).toBe('Bearer id-token');
    expect(seen?.signal).toBeInstanceOf(AbortSignal);
  });

  it('a mint that times out counts as a failed mint', async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    const health = new MintHealth();
    const mint = httpsMint(CFG, { fetchFn: hanging, timeoutMs: 20 });
    await expect(trackMint(health, () => mint('id-token'))).rejects.toThrow();
    expect(health.healthy()).toBe(false);
  });
});

describe('redeemLoginCode', () => {
  const reply = (body: unknown) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { json: async () => body } as Response;
    }) as unknown as typeof fetch;
    return { fetchFn, calls };
  };

  it('posts the code and tenant without any credentials and returns the sign-in', async () => {
    const { fetchFn, calls } = reply({ result: { customToken: 'ct', appCheckToken: 'ac', appCheckExpireTimeMillis: 5, email: 'hans@x.ch' } });
    await expect(redeemLoginCode(CFG, 'scs', 'K7QM-3XRT-P9WA', fetchFn)).resolves.toEqual({ customToken: 'ct', appCheck: { token: 'ac', expireTimeMillis: 5 }, email: 'hans@x.ch' });
    expect(calls[0].url).toBe(callableUrl(CFG, 'redeemFileSyncLoginCode'));
    expect(calls[0].url).toBe('https://europe-west6-demo.cloudfunctions.net/redeemFileSyncLoginCode');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ data: { code: 'K7QM-3XRT-P9WA', tenantId: 'scs' } });
    expect(JSON.stringify(calls[0].init.headers)).not.toMatch(/Authorization|AppCheck/i);
  });

  it('turns a refusal into code/<status>', async () => {
    const { fetchFn } = reply({ error: { status: 'DEADLINE_EXCEEDED', message: 'x' } });
    await expect(redeemLoginCode(CFG, 'scs', 'c', fetchFn)).rejects.toMatchObject({ code: 'code/deadline-exceeded' });
  });

  it('an answer that is not JSON (an overload page) is code/server-error, not a network problem', async () => {
    const html = (async () => ({ json: async () => { throw new SyntaxError('<html>'); } }) as unknown as Response) as unknown as typeof fetch;
    await expect(redeemLoginCode(CFG, 'scs', 'c', html)).rejects.toMatchObject({ code: 'code/server-error' });
  });

  it('a network failure is code/unreachable, an odd answer code/malformed', async () => {
    const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    await expect(redeemLoginCode(CFG, 'scs', 'c', down)).rejects.toMatchObject({ code: 'code/unreachable' });
    const { fetchFn } = reply({ result: { customToken: 'ct' } });
    await expect(redeemLoginCode(CFG, 'scs', 'c', fetchFn)).rejects.toMatchObject({ code: 'code/malformed' });
  });
});

// Firebase Auth reloads the stored user at start (accounts:lookup), which Auth enforces App Check on; the
// App Check provider therefore needs an ID token before Auth has a current user (2026-12-02, scs).
describe('storedAuthUser', () => {
  it('finds the persisted user of this app in the Keychain map', () => {
    const user = { uid: 'u1' };
    expect(storedAuthUser(JSON.stringify({ 'firebase:authUser:k:sync-scs': user, other: 1 }), 'k', 'sync-scs')).toEqual(user);
  });
  it('is undefined for another app, no item, or a damaged item', () => {
    expect(storedAuthUser(JSON.stringify({ 'firebase:authUser:k:sync-bka': {} }), 'k', 'sync-scs')).toBeUndefined();
    expect(storedAuthUser(undefined, 'k', 'sync-scs')).toBeUndefined();
    expect(storedAuthUser('{broken', 'k', 'sync-scs')).toBeUndefined();
  });
});

describe('bootstrapIdToken', () => {
  const NOW = 1_000_000;
  const user = (expirationTime: number) => ({ stsTokenManager: { accessToken: 'stored-id', refreshToken: 'rt', expirationTime } });
  const never = async (): Promise<string> => { throw new Error('no refresh expected'); };

  it('uses the stored ID token while it is valid for more than five minutes', async () => {
    await expect(bootstrapIdToken(user(NOW + 6 * 60_000), NOW, never)).resolves.toBe('stored-id');
  });
  it('refreshes a token that expires within five minutes or has expired', async () => {
    const seen: string[] = [];
    const refresh = async (rt: string) => { seen.push(rt); return 'fresh-id'; };
    await expect(bootstrapIdToken(user(NOW + 4 * 60_000), NOW, refresh)).resolves.toBe('fresh-id');
    await expect(bootstrapIdToken(user(NOW - 1), NOW, refresh)).resolves.toBe('fresh-id');
    expect(seen).toEqual(['rt', 'rt']);
  });
  it('is undefined without a stored user or tokens', async () => {
    await expect(bootstrapIdToken(undefined, NOW, never)).resolves.toBeUndefined();
    await expect(bootstrapIdToken({ stsTokenManager: {} }, NOW, never)).resolves.toBeUndefined();
  });
});

describe('refreshIdToken', () => {
  it('posts the refresh token to securetoken with the API key and returns the new ID token', async () => {
    let url = '';
    let body = '';
    const fetchFn = (async (u: string, init: RequestInit) => {
      url = u;
      body = String(init.body);
      return new Response(JSON.stringify({ id_token: 'new-id', refresh_token: 'rt2' }));
    }) as unknown as typeof fetch;
    await expect(refreshIdToken(CFG, 'rt', fetchFn)).resolves.toBe('new-id');
    expect(url).toBe('https://securetoken.googleapis.com/v1/token?key=k');
    expect(new URLSearchParams(body).get('grant_type')).toBe('refresh_token');
    expect(new URLSearchParams(body).get('refresh_token')).toBe('rt');
  });
  it('targets the Auth emulator when configured', async () => {
    let url = '';
    const fetchFn = (async (u: string) => { url = u; return new Response(JSON.stringify({ id_token: 'x' })); }) as unknown as typeof fetch;
    await refreshIdToken({ ...CFG, emulator: { auth: '127.0.0.1:9099' } }, 'rt', fetchFn);
    expect(url).toBe('http://127.0.0.1:9099/securetoken.googleapis.com/v1/token?key=k');
  });
  it('throws when the refresh is refused', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ error: { message: 'TOKEN_EXPIRED' } }), { status: 400 })) as unknown as typeof fetch;
    await expect(refreshIdToken(CFG, 'rt', fetchFn)).rejects.toThrow('TOKEN_EXPIRED');
  });
});
