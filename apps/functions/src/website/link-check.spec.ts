import { describe, expect, it, vi } from 'vitest';
import { crawlAndCheck, type CrawlCaps } from './link-check';
import type { FetchLike } from './guarded-fetch';

const CAPS: CrawlCaps = { maxPages: 50, concurrency: 4, perUrlMs: 1000, totalMs: 60_000 };
const PUBLIC = async () => ['93.184.216.34'];

type Reply = { status: number; location?: string; html?: string };
function site(routes: Record<string, Reply | ((method: string) => Reply)>) {
  const calls: string[] = [];
  const fetchImpl = vi.fn<FetchLike>(async (url, init) => {
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    const r = routes[url] ?? { status: 404 };
    const reply = typeof r === 'function' ? r(method) : r;
    return {
      status: reply.status,
      headers: { get: (n: string) => (n.toLowerCase() === 'location' ? (reply.location ?? null) : null) },
      text: async () => reply.html ?? '',
      body: null,
    };
  });
  return { fetchImpl, calls };
}
const run = (start: string, s: ReturnType<typeof site>, caps: Partial<CrawlCaps> = {}) =>
  crawlAndCheck(start, { ...CAPS, ...caps }, { fetchImpl: s.fetchImpl, lookup: PUBLIC });

describe('crawlAndCheck', () => {
  it('crawls two pages linking each other once each', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="/b">b</a>' },
      'https://a.ch/b': { status: 200, html: '<a href="/">home</a>' },
    });
    const r = await run('https://a.ch/', s);
    expect(r).toMatchObject({ pagesCrawled: 2, urlsChecked: 2, truncated: false, broken: [] });
    expect(s.calls.filter((c) => c === 'GET https://a.ch/b')).toHaveLength(1);
  });

  it('checks a shared asset once and lists both pages', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="/b">b</a><img src="/x.png">' },
      'https://a.ch/b': { status: 200, html: '<img src="/x.png">' },
      'https://a.ch/x.png': { status: 404 },
    });
    const r = await run('https://a.ch/', s);
    expect(s.calls.filter((c) => c.endsWith('/x.png'))).toHaveLength(1);
    expect(r.broken).toEqual([{ url: 'https://a.ch/x.png', foundOn: ['https://a.ch/', 'https://a.ch/b'], status: 404 }]);
  });

  it('falls back to GET when HEAD answers 405', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="https://o.com/p">o</a>' },
      'https://o.com/p': (m) => ({ status: m === 'HEAD' ? 405 : 200 }),
    });
    const r = await run('https://a.ch/', s);
    expect(s.calls).toContain('GET https://o.com/p');
    expect(r.broken).toEqual([]);
  });

  it('reports an outside 403 as uncheckable', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="https://o.com/p">o</a>' },
      'https://o.com/p': { status: 403 },
    });
    expect((await run('https://a.ch/', s)).broken).toEqual([{ url: 'https://o.com/p', foundOn: ['https://a.ch/'], status: 403, uncheckable: true }]);
  });

  it('reports a redirect chain over the cap as tooManyRedirects', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="https://o.com/loop">o</a>' },
      'https://o.com/loop': { status: 302, location: '/loop' },
    });
    const r = await run('https://a.ch/', s);
    expect(r.broken).toEqual([{ url: 'https://o.com/loop', foundOn: ['https://a.ch/'], error: 'tooManyRedirects' }]);
    expect(s.calls.filter((c) => c.includes('/loop'))).toHaveLength(6);
  });

  it('reports a blocked same-host page as an error', async () => {
    const s = site({ 'https://a.ch/': { status: 200 } });
    const r = await crawlAndCheck('https://a.ch/', CAPS, { fetchImpl: s.fetchImpl, lookup: async () => ['10.0.0.1'] });
    expect(r.broken).toEqual([{ url: 'https://a.ch/', foundOn: [], error: 'blockedTarget' }]);
    expect(s.fetchImpl).not.toHaveBeenCalled();
  });

  it('marks an outside link to a blocked address uncheckable', async () => {
    const s = site({ 'https://a.ch/': { status: 200, html: '<a href="https://in.com/">i</a>' } });
    const lookup = async (h: string) => (h === 'in.com' ? ['10.0.0.1'] : ['93.184.216.34']);
    const r = await crawlAndCheck('https://a.ch/', CAPS, { fetchImpl: s.fetchImpl, lookup });
    expect(r.broken).toEqual([{ url: 'https://in.com/', foundOn: ['https://a.ch/'], error: 'blockedTarget', uncheckable: true }]);
  });

  it('truncates at the page cap', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="/b">b</a><a href="/c">c</a>' },
      'https://a.ch/b': { status: 200 },
      'https://a.ch/c': { status: 200 },
    });
    const r = await run('https://a.ch/', s, { maxPages: 2, concurrency: 1 });
    expect(r.truncated).toBe(true);
    expect(r.pagesCrawled).toBe(2);
  });

  it('truncates at the total time cap and keeps what it found', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="/b">b</a><a href="/gone">g</a>' },
      'https://a.ch/b': { status: 200 },
      'https://a.ch/gone': { status: 404 },
    });
    let now = 0;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (now += 40_000));
    try {
      const r = await run('https://a.ch/', s, { totalMs: 100_000 });
      expect(r.truncated).toBe(true);
      expect(r.pagesCrawled).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('fetches the home page once when the start URL has no slash', async () => {
    const s = site({ 'https://a.ch/': { status: 200, html: '<a href="/">home</a>' } });
    const r = await run('https://a.ch', s);
    expect(s.calls).toEqual(['GET https://a.ch/']);
    expect(r.broken).toEqual([]);
  });

  it('treats a link to the www twin as a same-host page', async () => {
    const s = site({
      'https://a.ch/': { status: 200, html: '<a href="https://www.a.ch/b">b</a>' },
      'https://www.a.ch/b': { status: 200 },
    });
    const r = await run('https://a.ch/', s);
    expect(r.pagesCrawled).toBe(2);
    expect(s.calls).toEqual(['GET https://a.ch/', 'GET https://www.a.ch/b']);
  });

  it('does not parse a non-html response', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => ({
      status: 200,
      headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? 'application/pdf' : null) },
      text: async () => '<a href="/b">b</a>',
      body: null,
    }));
    const r = await crawlAndCheck('https://a.ch/', CAPS, { fetchImpl, lookup: PUBLIC });
    expect(r.pagesCrawled).toBe(1);
  });

  it('maps errors to stable codes', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) => {
      if (url === 'https://a.ch/') return { status: 200, headers: { get: () => null }, text: async () => '<a href="https://o.com/">o</a>', body: null };
      throw Object.assign(new Error('getaddrinfo ENOTFOUND o.com'), { code: 'ENOTFOUND' });
    });
    const r = await crawlAndCheck('https://a.ch/', CAPS, { fetchImpl, lookup: PUBLIC });
    expect(r.broken[0].error).toBe('dnsError');
  });

  it('returns truncated, without a broken entry, when the crawl cap aborts an in-flight request', async () => {
    const hang: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    const r = await crawlAndCheck('https://a.ch/', { ...CAPS, totalMs: 50, perUrlMs: 5000 }, { fetchImpl: hang, lookup: PUBLIC });
    expect(r.truncated).toBe(true);
    expect(r.broken).toEqual([]);
  });

  it('reports a per-URL timeout as timeout', async () => {
    const fetchImpl: FetchLike = (url, init) =>
      url === 'https://a.ch/'
        ? Promise.resolve({ status: 200, headers: { get: () => null }, text: async () => '<a href="https://o.com/">o</a>', body: null })
        : new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    const r = await crawlAndCheck('https://a.ch/', { ...CAPS, perUrlMs: 30 }, { fetchImpl, lookup: PUBLIC });
    expect(r.truncated).toBe(false);
    expect(r.broken).toEqual([{ url: 'https://o.com/', foundOn: ['https://a.ch/'], error: 'timeout' }]);
  });
});
