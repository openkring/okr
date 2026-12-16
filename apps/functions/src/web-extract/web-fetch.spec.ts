import { describe, expect, it, vi } from 'vitest';

import { type RawResponse, WebFetcher } from './web-fetch';

const page = (body = '<p>x</p>'): RawResponse => ({ status: 200, location: '', contentType: 'text/html', body: Buffer.from(body) });
const redirect = (status: number, location: string): RawResponse => ({ status, location, contentType: '', body: Buffer.alloc(0) });
const missing = redirect(404, '');

function setup(answers: Record<string, RawResponse>) {
  const request = vi.fn(async (url: string) => answers[url] ?? (url.endsWith('/robots.txt') ? missing : page()));
  return { request, fetcher: new WebFetcher({ request, lookup: async (host) => [host === 'intern.example.org' ? '10.0.0.5' : '93.184.216.34'] }) };
}
const pagesRequested = (request: ReturnType<typeof vi.fn>) => request.mock.calls.map((c) => c[0] as string).filter((u) => !u.endsWith('/robots.txt'));

describe('WebFetcher', () => {
  it.each(['http://169.254.169.254/latest', 'https://intern.example.org/'])('refuses a redirect to the internal host %s', async (target) => {
    const { fetcher, request } = setup({ 'https://a.org/': redirect(302, target) });
    await expect(fetcher.fetch('https://a.org/', 100)).rejects.toMatchObject({ code: 'invalid' });
    expect(pagesRequested(request)).toEqual(['https://a.org/']);
  });

  it('reports a permanent move, not a temporary one', async () => {
    const { fetcher } = setup({ 'https://a.org/': redirect(301, 'https://b.org/'), 'https://c.org/': redirect(302, 'https://b.org/') });
    expect((await fetcher.fetch('https://a.org/', 100)).movedTo).toBe('https://b.org/');
    expect((await fetcher.fetch('https://c.org/', 100)).movedTo).toBe('');
  });

  it('keeps only the permanent part of a mixed chain', async () => {
    const { fetcher } = setup({ 'https://a.org/': redirect(301, 'https://b.org/'), 'https://b.org/': redirect(302, 'https://b.org/de') });
    expect(await fetcher.fetch('https://a.org/', 100)).toMatchObject({ movedTo: 'https://b.org/', url: 'https://b.org/de' });
  });

  it('respects robots.txt without requesting the page', async () => {
    const { fetcher, request } = setup({ 'https://a.org/robots.txt': page('User-agent: *\nDisallow: /') });
    await expect(fetcher.fetch('https://a.org/', 100)).rejects.toMatchObject({ code: 'refused' });
    expect(pagesRequested(request)).toEqual([]);
  });

  it('never contacts a social network', async () => {
    const { fetcher, request } = setup({});
    await expect(fetcher.fetch('https://www.linkedin.com/in/x', 100)).rejects.toMatchObject({ code: 'refused' });
    expect(request).not.toHaveBeenCalled();
  });

  it('asks for robots.txt once per host', async () => {
    const { fetcher, request } = setup({});
    await fetcher.fetch('https://a.org/', 100);
    await fetcher.fetch('https://a.org/team', 100);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('gives up on a redirect loop', async () => {
    const { fetcher } = setup({ 'https://a.org/': redirect(302, 'https://a.org/') });
    await expect(fetcher.fetch('https://a.org/', 100)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('maps a refusal of the server', async () => {
    const { fetcher } = setup({ 'https://a.org/': redirect(403, '') });
    await expect(fetcher.fetch('https://a.org/', 100)).rejects.toMatchObject({ code: 'refused' });
  });
});
