import { describe, expect, it, vi } from 'vitest';
import type { WebsiteModel } from '@okr/shared-models';
import { buildReviewRows, productionReviewDeps, type FetchLike } from './website-review';

function site(okey: string, over: Partial<WebsiteModel> = {}): WebsiteModel {
  return { okey, name: okey, tenants: [okey], isArchived: false, hostingSite: '', domain: '', ...over } as WebsiteModel;
}
const res = (status: number, body = '') => ({ status, headers: { get: () => null }, text: async () => body });
const HOME = '<a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a>';

function run(sites: WebsiteModel[], fetch: FetchLike, cookie: (t: string) => Promise<boolean> = async () => false) {
  return buildReviewRows({ sites, cookieBanner: cookie, fetch, timeoutMs: 50, lookup: async () => ['93.184.216.34'] });
}

describe('buildReviewRows', () => {
  it('derives the url from domain, else the Hosting host, else null', async () => {
    const fetch = vi.fn(async () => res(404));
    const rows = await run([site('a', { domain: 'https://a.ch' }), site('b', { hostingSite: 'b-x' }), site('c')], fetch);
    expect(rows.map((r) => r.url)).toEqual(['https://a.ch', 'https://b-x.web.app', null]);
  });

  it('does not probe an archived site', async () => {
    const fetch = vi.fn(async () => res(200));
    const [row] = await run([site('a', { domain: 'https://a.ch', isArchived: true })], fetch);
    expect(fetch).not.toHaveBeenCalled();
    expect(row.isArchived).toBe(true);
    expect(row.pages).toEqual({ impressum: null, privacy: null, terms: null, styleguide: null });
  });

  it('marks every page unknown when the home page times out', async () => {
    const fetch: FetchLike = (_u, init) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('timeout'))));
    const [row] = await run([site('a', { domain: 'https://a.ch' })], fetch);
    expect(row.pages).toEqual({ impressum: 'unknown', privacy: 'unknown', terms: 'unknown', styleguide: 'unknown' });
  });

  it('counts a found link only when it answers 200', async () => {
    const fetch: FetchLike = async (url, init) => {
      if (init?.method === 'GET' && url === 'https://a.ch') return res(200, HOME);
      if (url === 'https://a.ch/impressum') return res(200);
      if (url === 'https://a.ch/styleguide') return res(200);
      return res(404);
    };
    const [row] = await run([site('a', { domain: 'https://a.ch' })], fetch);
    expect(row.pages).toEqual({ impressum: 'https://a.ch/impressum', privacy: null, terms: null, styleguide: 'https://a.ch/styleguide' });
  });

  it('reads links against the final url after a redirect to www', async () => {
    const fetch: FetchLike = async (url, init) => {
      if (init?.method === 'GET' && url === 'https://a.ch') return { status: 301, headers: { get: (n: string) => (n.toLowerCase() === 'location' ? 'https://www.a.ch/' : null) }, text: async () => '' };
      if (init?.method === 'GET' && url === 'https://www.a.ch/') return res(200, HOME);
      if (url === 'https://www.a.ch/impressum') return res(200);
      return res(404);
    };
    const [row] = await run([site('a', { domain: 'https://a.ch' })], fetch);
    expect(row.pages.impressum).toBe('https://www.a.ch/impressum');
  });

  it('falls back to GET when HEAD answers 405', async () => {
    const fetch: FetchLike = async (url, init) => {
      if (url === 'https://a.ch') return res(200, HOME);
      if (url === 'https://a.ch/impressum') return init?.method === 'HEAD' ? res(405) : res(200);
      return res(404);
    };
    const [row] = await run([site('a', { domain: 'https://a.ch' })], fetch);
    expect(row.pages.impressum).toBe('https://a.ch/impressum');
  });

  it('reads cookieBannerEnabled for tenants[0]', async () => {
    const cookie = vi.fn(async (t: string) => t === 'x');
    const rows = await run([site('a', { tenants: ['x', 'y'] }), site('b', { tenants: ['b'] })], async () => res(404), cookie);
    expect(cookie).toHaveBeenCalledWith('x');
    expect(cookie).not.toHaveBeenCalledWith('y');
    expect(rows.map((r) => r.cookieBannerEnabled)).toEqual([true, false]);
  });

  it('marks a live site without domain and Hosting site as unknown, not missing', async () => {
    const fetch = vi.fn(async () => res(200));
    const [row] = await run([site('a')], fetch);
    expect(fetch).not.toHaveBeenCalled();
    expect(row.url).toBeNull();
    expect(row.pages).toEqual({ impressum: 'unknown', privacy: 'unknown', terms: 'unknown', styleguide: 'unknown' });
  });

  it('keeps the other rows when one site breaks the probe', async () => {
    const fetch: FetchLike = (url) => {
      if (url.includes('bad')) throw new Error('sync boom');
      return Promise.resolve(res(404));
    };
    const rows = await run([site('a', { domain: 'https://a.ch' }), site('bad', { domain: 'http://[broken' }), site('b', { domain: 'https://bad.ch' })], fetch);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.siteId === 'bad')?.pages.impressum).toBe('unknown');
    expect(rows.find((r) => r.siteId === 'b')?.pages.impressum).toBe('unknown');
    expect(rows.find((r) => r.siteId === 'a')?.pages.impressum).toBe('unknown'); // home 404
  });

  it('refuses a private target as unknown', async () => {
    const fetch = vi.fn(async () => res(200));
    const [row] = await buildReviewRows({ sites: [site('a', { domain: 'https://intranet.ch' })], cookieBanner: async () => false, fetch, timeoutMs: 50, lookup: async () => ['10.0.0.5'] });
    expect(fetch).not.toHaveBeenCalled();
    expect(row.pages.impressum).toBe('unknown');
  });

  it('carries the fields the operator edit starts from', async () => {
    const taglineI18n = { en: 'Rowing' };
    const [row] = await run([site('a', { languages: ['de', 'en'], tagline: 'Rudern', taglineI18n } as Partial<WebsiteModel>)], async () => res(404));
    expect(row.languages).toEqual(['de', 'en']);
    expect(row.tagline).toBe('Rudern');
    expect(row.taglineI18n).toEqual(taglineI18n);
  });

  it('defaults missing languages and tagline on a legacy doc', async () => {
    const [row] = await run([site('a')], async () => res(404));
    expect(row.languages).toEqual([]);
    expect(row.tagline).toBe('');
    expect(row.taglineI18n).toBeUndefined();
  });

  it('sorts rows by name', async () => {
    const rows = await run([site('z', { name: 'Zeta' }), site('a', { name: 'Alpha' })], async () => res(404));
    expect(rows.map((r) => r.name)).toEqual(['Alpha', 'Zeta']);
  });

  it('production deps never carry a fetch (the global one would bypass the address guard)', () => {
    const deps = productionReviewDeps([], async () => false);
    expect(deps.fetch).toBeUndefined();
    expect('fetch' in deps).toBe(false);
  });
});
