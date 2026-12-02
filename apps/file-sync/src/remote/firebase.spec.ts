import { describe, expect, it } from 'vitest';

import { readOrUnreadable, refusing, RemoteRefusedError, RemoteUnavailableError } from './remote-adapter';
import { callableUrl, httpsMint, MintHealth, mintUrl, parseMintResponse, redeemLoginCode, trackMint } from './firebase';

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
