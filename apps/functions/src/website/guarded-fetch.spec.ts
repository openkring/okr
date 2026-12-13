import { describe, expect, it, vi } from 'vitest';
import { createGuardedLookup, guardedFetch, isBlockedAddress, type FetchLike } from './guarded-fetch';

const PUBLIC = async () => ['93.184.216.34'];
const reply = (status: number, location?: string) => ({
  status,
  headers: { get: (n: string) => (n.toLowerCase() === 'location' ? (location ?? null) : null) },
  text: async () => 'body',
  body: { cancel: vi.fn(async () => undefined) },
});
const INIT = { method: 'HEAD' as const, timeoutMs: 50 };

describe('guardedFetch', () => {
  it('fetches https to a public address', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(200));
    expect(await guardedFetch('https://a.ch/x', INIT, { lookup: PUBLIC, fetchImpl })).toEqual({ status: 200, finalUrl: 'https://a.ch/x' });
    expect(fetchImpl.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it('cancels the body when only the status is needed', async () => {
    const r = reply(200);
    await guardedFetch('https://a.ch', INIT, { lookup: PUBLIC, fetchImpl: async () => r });
    expect(r.body.cancel).toHaveBeenCalled();
  });

  it('reads the body on request', async () => {
    const out = await guardedFetch('https://a.ch', { method: 'GET', timeoutMs: 50 }, { lookup: PUBLIC, fetchImpl: async () => reply(200), wantBody: true });
    expect(out.body).toBe('body');
  });

  it.each(['http://127.0.0.1/', 'http://10.1.2.3/', 'http://[::1]/', 'http://localhost/', 'http://metadata.google.internal/', 'ftp://a.ch/', 'http://169.254.169.254/'])('refuses %s', async (url) => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(200));
    await expect(guardedFetch(url, INIT, { lookup: PUBLIC, fetchImpl })).rejects.toThrow('blocked-target');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a hostname that resolves to a private address', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(200));
    await expect(guardedFetch('https://evil.example', INIT, { lookup: async () => ['93.184.216.34', '192.168.1.1'], fetchImpl })).rejects.toThrow('blocked-target');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a redirect to 127.0.0.1', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (u) => (u.startsWith('https://a.ch') ? reply(302, 'http://127.0.0.1/admin') : reply(200)));
    await expect(guardedFetch('https://a.ch', INIT, { lookup: PUBLIC, fetchImpl })).rejects.toThrow('blocked-target');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('stops at an off-host redirect when sameHostAs is set', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(301, 'https://other.ch/'));
    expect(await guardedFetch('https://a.ch', INIT, { lookup: PUBLIC, fetchImpl, sameHostAs: 'a.ch' })).toEqual({ status: 301, finalUrl: 'https://a.ch' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('follows a same-host redirect', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (u) => (u === 'https://a.ch' ? reply(301, '/new') : reply(200)));
    expect(await guardedFetch('https://a.ch', INIT, { lookup: PUBLIC, fetchImpl, sameHostAs: 'a.ch' })).toEqual({ status: 200, finalUrl: 'https://a.ch/new' });
  });

  it('treats the apex and its www twin as the same host, both ways', async () => {
    const toWww = vi.fn<FetchLike>(async (u) => (u === 'https://a.ch/impressum' ? reply(301, 'https://www.a.ch/impressum') : reply(200)));
    expect(await guardedFetch('https://a.ch/impressum', INIT, { lookup: PUBLIC, fetchImpl: toWww, sameHostAs: 'a.ch' })).toEqual({ status: 200, finalUrl: 'https://www.a.ch/impressum' });
    const toApex = vi.fn<FetchLike>(async (u) => (u.startsWith('https://www.') ? reply(301, 'https://A.CH/x') : reply(200)));
    expect((await guardedFetch('https://www.a.ch/x', INIT, { lookup: PUBLIC, fetchImpl: toApex, sameHostAs: 'a.ch' })).status).toBe(200);
  });

  it('re-checks the address on a www hop', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (u) => (u === 'https://a.ch/' ? reply(301, 'https://www.a.ch/') : reply(200)));
    const lookup = async (h: string) => (h === 'www.a.ch' ? ['10.0.0.1'] : ['93.184.216.34']);
    await expect(guardedFetch('https://a.ch/', INIT, { lookup, fetchImpl, sameHostAs: 'a.ch' })).rejects.toThrow('blocked-target');
  });

  it('stops a redirect loop at the cap', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(302, '/loop'));
    await expect(guardedFetch('https://a.ch', INIT, { lookup: PUBLIC, fetchImpl, maxRedirects: 3 })).rejects.toThrow('too-many-redirects');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe('guardedFetch time budget', () => {
  it('shares one per-call budget across redirect hops', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (u, init) => {
      await new Promise((r) => setTimeout(r, 40));
      if (init?.signal?.aborted) throw init.signal.reason;
      return u.endsWith('/3') ? reply(200) : reply(302, `${u.replace(/\/\d*$/, '')}/${Number(u.split('/').pop() ?? 0) + 1}`);
    });
    await expect(guardedFetch('https://a.ch/0', { method: 'GET', timeoutMs: 100 }, { lookup: PUBLIC, fetchImpl })).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('aborts a hanging DNS lookup with the caller signal', async () => {
    const ac = new AbortController();
    const p = guardedFetch('https://a.ch', { method: 'GET', timeoutMs: 5000, signal: ac.signal }, { lookup: () => new Promise<string[]>(() => undefined), fetchImpl: vi.fn<FetchLike>() });
    ac.abort(new Error('cut'));
    await expect(p).rejects.toThrow('cut');
  });

  it('returns the content type of the final response', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => ({ ...reply(200), headers: { get: (n: string) => (n === 'content-type' ? 'text/html' : null) } }));
    expect((await guardedFetch('https://a.ch/', INIT, { lookup: PUBLIC, fetchImpl })).contentType).toBe('text/html');
  });
});

describe('isBlockedAddress', () => {
  it.each(['0.0.0.0', '10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '127.0.0.1', '::1', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '::7f00:1', '::a9fe:a9fe', '64:ff9b::7f00:1', '64:ff9b::808:808', '2002:7f00:1::', '2002:808:808::1', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255', 'ff02::1', 'ff00::'])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });
  it.each(['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:2800:220:1::1', '::ffff:93.184.216.34'])('allows %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe('createGuardedLookup', () => {
  const run = (addrs: string[], options: { all?: boolean } = {}) =>
    new Promise<{ err: Error | null; address?: unknown }>((done) =>
      createGuardedLookup(async () => addrs.map((address) => ({ address, family: 4 })))('a.ch', options, (err, address) => done({ err, address })));

  it('passes a public address (single and all)', async () => {
    expect(await run(['93.184.216.34'])).toEqual({ err: null, address: '93.184.216.34' });
    expect((await run(['93.184.216.34'], { all: true })).address).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('refuses a metadata address, also when mixed with a public one', async () => {
    expect((await run(['169.254.169.254'])).err?.message).toBe('blocked-target');
    expect((await run(['93.184.216.34', '169.254.169.254'], { all: true })).err?.message).toBe('blocked-target');
  });
});
