import { describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';

import {
  fetchPage, isAllowedByRobots, normaliseUrl, pickSubpages, readSiteFacts, readWebsite, WEB_PAGE_MAX_BYTES, type WebsiteDeps,
} from './website';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }));

const publicDns = async () => ['93.184.216.34'];
const ctx = { tenantId: 'kring', uid: 'u1', isAdmin: true };

type Page = { data: string; contentType?: string; status?: number; finalUrl?: string };

function deps(pages: Record<string, Page | Error>, cached: unknown = null) {
  const fetch = vi.fn(async (url: string) => {
    const page = pages[url];
    if (!page) throw Object.assign(new Error('404'), { response: { status: 404 } });
    if (page instanceof Error) throw page;
    return {
      data: page.data, headers: { 'content-type': page.contentType ?? 'text/html; charset=utf-8' }, status: page.status ?? 200,
      request: page.finalUrl ? { res: { responseUrl: page.finalUrl } } : undefined,
    };
  });
  const readCache = vi.fn(async () => cached);
  const writeCache = vi.fn(async () => undefined);
  const d: WebsiteDeps = {
    fetch: fetch as unknown as WebsiteDeps['fetch'],
    lookup: publicDns,
    readCache: readCache as unknown as WebsiteDeps['readCache'],
    writeCache,
    now: () => Date.UTC(2026, 11, 4),
  };
  return { d, fetch, readCache, writeCache };
}

describe('normaliseUrl', () => {
  it('adds https, lowercases the host and drops the hash and a trailing slash', () => {
    expect(normaliseUrl(' WWW.Verein.CH/Kontakt/#x ')).toBe('https://www.verein.ch/Kontakt');
    expect(normaliseUrl('http://verein.ch')).toBe('http://verein.ch/');
  });

  it('refuses a non-http scheme', () => {
    expect(() => normaliseUrl('ftp://verein.ch')).toThrow(HttpsError);
  });
});

describe('pickSubpages', () => {
  const html = `
    <a href="/news">News</a>
    <a href="/kontakt">Kontakt</a>
    <a href="https://other.ch/kontakt">fremd</a>
    <a href="mailto:info@verein.ch">Mail</a>
    <a href="/%C3%BCber-uns">Über uns</a>
    <a href="/impressum">Impressum</a>
    <a href="/kontakt#form">Kontakt nochmals</a>`;

  it('returns at most two same-host links whose path matches', () => {
    const subs = pickSubpages(html, 'https://www.verein.ch/');
    expect(subs).toEqual(['https://www.verein.ch/kontakt', 'https://www.verein.ch/%C3%BCber-uns']);
  });

  it('never returns the base page itself', () => {
    expect(pickSubpages('<a href="/kontakt">x</a>', 'https://verein.ch/kontakt')).toEqual([]);
  });
});

describe('isAllowedByRobots', () => {
  const robots = 'User-agent: *\nDisallow: /intern\nAllow: /intern/public\n\nUser-agent: other\nDisallow: /';
  it('applies the * group, longest match wins', () => {
    expect(isAllowedByRobots(robots, '/kontakt')).toBe(true);
    expect(isAllowedByRobots(robots, '/intern/x')).toBe(false);
    expect(isAllowedByRobots(robots, '/intern/public/a')).toBe(true);
  });

  it('allows everything for an empty file', () => {
    expect(isAllowedByRobots('', '/x')).toBe(true);
  });
});

describe('fetchPage', () => {
  it('refuses a private address with a blocked error and never fetches', async () => {
    const { d, fetch } = deps({});
    await expect(fetchPage('https://10.0.0.1/', d)).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'blocked' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a non-html content type with a plain message', async () => {
    const { d } = deps({ 'https://verein.ch/': { data: '%PDF', contentType: 'application/pdf' } });
    await expect(fetchPage('https://verein.ch/', d)).rejects.toMatchObject({
      code: 'failed-precondition', message: 'Die Website konnte nicht gelesen werden.', details: { reason: 'content-type' },
    });
  });

  it('cuts a body over 1 MB', async () => {
    const big = '<p>' + 'a'.repeat(WEB_PAGE_MAX_BYTES + 5000) + '</p>';
    const { d } = deps({ 'https://verein.ch/': { data: big } });
    const { html } = await fetchPage('https://verein.ch/', d);
    expect(html.length).toBe(WEB_PAGE_MAX_BYTES);
  });

  it('maps an axios maxContentLength abort to a «too large» reason', async () => {
    const { d } = deps({ 'https://verein.ch/': new Error('maxContentLength size of 2097152 exceeded') });
    await expect(fetchPage('https://verein.ch/', d)).rejects.toMatchObject({
      code: 'failed-precondition', message: 'Die Seite ist zu gross, um gelesen zu werden.', details: { reason: 'too-large' },
    });
  });

  it('reports the URL served after redirects', async () => {
    const { d } = deps({ 'https://verein.ch/': { data: '<p>x</p>', finalUrl: 'https://www.verein.ch/home' } });
    expect((await fetchPage('https://verein.ch/', d)).finalUrl).toBe('https://www.verein.ch/home');
  });
});

describe('readWebsite', () => {
  const main = '<html><body><h1>Ruderclub</h1><a href="/kontakt">Kontakt</a><a href="/verein">Verein</a><a href="/impressum">I</a></body></html>';

  it('reads the page and at most two subpages, then caches the texts', async () => {
    const { d, fetch, writeCache } = deps({
      'https://verein.ch/robots.txt': { data: 'User-agent: *\nDisallow: /intern', contentType: 'text/plain' },
      'https://verein.ch/': { data: main },
      'https://verein.ch/kontakt': { data: '<p>Kontakt: info@verein.ch</p>' },
      'https://verein.ch/verein': { data: '<p>Gegründet 1890</p>' },
    });
    const pages = await readWebsite('verein.ch', ctx, d);
    expect(pages.map((p) => p.url)).toEqual(['https://verein.ch/', 'https://verein.ch/kontakt', 'https://verein.ch/verein']);
    expect(pages[1].text).toContain('info@verein.ch');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(writeCache).toHaveBeenCalledTimes(1);
  });

  it('serves a fresh cache entry without fetching', async () => {
    const cached = { raw: [{ url: 'https://verein.ch/', text: 'cached' }], expiresAtMs: Date.UTC(2026, 11, 10), storedAtMs: 0, sourceTimestamp: null, etag: null };
    const { d, fetch } = deps({}, cached);
    const pages = await readWebsite('https://verein.ch/', ctx, d);
    expect(pages[0].text).toBe('cached');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('honours robots.txt for the given page', async () => {
    const { d } = deps({
      'https://verein.ch/robots.txt': { data: 'User-agent: *\nDisallow: /', contentType: 'text/plain' },
      'https://verein.ch/': { data: main },
    });
    await expect(readWebsite('https://verein.ch/', ctx, d)).rejects.toMatchObject({ details: { reason: 'robots' } });
  });

  it('resolves subpages against the redirected base and its robots.txt', async () => {
    // /impressum is picked first and refused by the served host's robots.txt; https://verein.ch/kontakt is another host now
    const page = '<a href="/impressum">I</a><a href="https://verein.ch/kontakt">alt</a><a href="kontakt">Kontakt</a>';
    const { d, fetch } = deps({
      'https://verein.ch/': { data: page, finalUrl: 'https://club.example.ch/de/' },
      'https://club.example.ch/robots.txt': { data: 'User-agent: *\nDisallow: /impressum', contentType: 'text/plain' },
      'https://club.example.ch/de/kontakt': { data: '<p>Kontakt</p>' },
    });
    const pages = await readWebsite('https://verein.ch/', ctx, d);
    expect(pages.map((p) => p.url)).toEqual(['https://verein.ch/', 'https://club.example.ch/de/kontakt']);
    expect(fetch).toHaveBeenCalledWith('https://club.example.ch/robots.txt', expect.anything());
  });

  it('skips a subpage that fails and keeps the rest', async () => {
    const { d } = deps({
      'https://verein.ch/': { data: main },
      'https://verein.ch/kontakt': new Error('boom'),
      'https://verein.ch/verein': { data: '<p>Verein</p>' },
    });
    const pages = await readWebsite('https://verein.ch/', ctx, d);
    expect(pages.map((p) => p.url)).toEqual(['https://verein.ch/', 'https://verein.ch/verein']);
  });
});

describe('readSiteFacts', () => {
  const main = '<html><head><title>Startseite | Ruderclub Muster</title></head><body><a href="/kontakt">Kontakt</a></body></html>';

  it('reads the page and its contact page under the same guards and returns what they state', async () => {
    const { d, fetch, writeCache } = deps({
      'https://verein.ch/': { data: main },
      'https://verein.ch/kontakt': { data: '<a href="mailto:info@verein.ch">Mail</a>' },
    });
    const facts = await readSiteFacts('verein.ch', d);
    expect(facts).toMatchObject({ name: 'Ruderclub Muster', email: 'info@verein.ch' });
    expect(fetch).toHaveBeenCalledWith('https://verein.ch/robots.txt', expect.anything());
    expect(writeCache).not.toHaveBeenCalled();
  });

  it('fails with the same reasons: robots, and an address that is no address', async () => {
    const { d } = deps({
      'https://verein.ch/robots.txt': { data: 'User-agent: *\nDisallow: /', contentType: 'text/plain' },
      'https://verein.ch/': { data: main },
    });
    await expect(readSiteFacts('https://verein.ch/', d)).rejects.toMatchObject({ details: { reason: 'robots' } });
    await expect(readSiteFacts('ftp://x.ch', d)).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('does not read the text cache', async () => {
    const cached = { raw: [{ url: 'https://verein.ch/', text: 'cached' }], expiresAtMs: Date.UTC(2026, 11, 10), storedAtMs: 0, sourceTimestamp: null, etag: null };
    const { d, fetch } = deps({ 'https://verein.ch/': { data: main } }, cached);
    await readSiteFacts('https://verein.ch/', d);
    expect(fetch).toHaveBeenCalled();
  });
});
