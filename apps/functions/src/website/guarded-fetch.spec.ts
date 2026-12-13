import { describe, expect, it, vi } from 'vitest';
import { guardedFetch, isBlockedAddress, type FetchLike } from './guarded-fetch';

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

  it('stops a redirect loop at the cap', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(302, '/loop'));
    await expect(guardedFetch('https://a.ch', INIT, { lookup: PUBLIC, fetchImpl, maxRedirects: 3 })).rejects.toThrow('blocked-target');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe('isBlockedAddress', () => {
  it.each(['0.0.0.0', '10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '127.0.0.1', '::1', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1'])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });
  it.each(['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:2800:220:1::1', '::ffff:93.184.216.34'])('allows %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});
