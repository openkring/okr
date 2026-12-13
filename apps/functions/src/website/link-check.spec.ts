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
});
