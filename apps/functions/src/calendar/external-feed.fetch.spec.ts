import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  errorCodeOf,
  FEED_REQUEST_HEADERS,
  FeedError,
  FeedFetchError,
  fetchFeed,
  FetchDeps,
  FETCH_TIMEOUT_MS,
  isPublicAddress,
  MAX_FEED_BYTES,
  normalizeFeedUrl,
  pinnedLookup,
} from './external-feed.fetch';

const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';

function codeOf(fn: () => unknown): FeedError | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof FeedFetchError ? e.code : undefined;
  }
  return undefined;
}

async function codeOfAsync(p: Promise<unknown>): Promise<FeedError | string> {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return e instanceof FeedFetchError ? e.code : `other: ${String(e)}`;
  }
}

/** Fake deps: hosts → addresses; urls → response factories. Records every request. */
function fakeDeps(dns: Record<string, string[]>, routes: Record<string, () => Response>) {
  const calls: { url: string; addresses: string[] }[] = [];
  const deps: FetchDeps = {
    lookup: async (host) => dns[host] ?? [],
    request: async (url, addresses) => {
      calls.push({ url, addresses });
      const route = routes[url];
      if (!route) throw new Error('no route');
      return route();
    },
  };
  return { deps, calls };
}

const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } });

describe('normalizeFeedUrl', () => {
  it('rewrites webcal to https', () => {
    expect(normalizeFeedUrl('webcal://a.ch/x.ics')).toBe('https://a.ch/x.ics');
  });

  it('trims and lower-cases the scheme', () => {
    expect(normalizeFeedUrl(' HTTPS://a.ch/x ')).toBe('https://a.ch/x');
  });

  it('keeps the query (private feed tokens) and drops the fragment', () => {
    expect(normalizeFeedUrl('https://a.ch/x.ics?token=abc#frag')).toBe('https://a.ch/x.ics?token=abc');
  });

  it('accepts an explicit port 443', () => {
    expect(normalizeFeedUrl('https://a.ch:443/x')).toBe('https://a.ch/x');
  });

  it.each(['http://a.ch', 'ftp://a.ch', 'https://a.ch:8443/x', 'https://user:pw@a.ch/', 'https://user@a.ch/', 'not a url', '', 'https://'])(
    'rejects %s as invalid-url',
    (input) => {
      expect(codeOf(() => normalizeFeedUrl(input))).toBe('invalid-url');
    },
  );

  it.each([
    'https://127.0.0.1/',
    'https://2130706433/', // decimal form of 127.0.0.1
    'https://0x7f.1/', // hex/short form
    'https://0177.0.0.1/', // octal form
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[64:ff9b::a9fe:a9fe]/',
  ])('rejects the non-public literal host %s as blocked-address', (input) => {
    expect(codeOf(() => normalizeFeedUrl(input))).toBe('blocked-address');
  });

  it('accepts a public literal host', () => {
    expect(normalizeFeedUrl('https://8.8.8.8/x')).toBe('https://8.8.8.8/x');
  });

  it('carries only the code, never the url', () => {
    expect.assertions(2);
    try {
      normalizeFeedUrl('https://secret-token@a.ch/');
    } catch (e) {
      expect((e as Error).message).toBe('invalid-url');
      expect(String((e as Error).stack)).not.toContain('secret-token');
    }
  });
});

describe('isPublicAddress', () => {
  it.each([
    '10.0.0.1',
    '172.16.5.5',
    '192.168.1.1',
    '127.0.0.1',
    '169.254.169.254',
    '0.0.0.0',
    '100.64.0.1',
    '198.18.0.1',
    '198.19.255.255',
    '224.0.0.1',
    '239.255.255.250',
    '240.0.0.1',
    '255.255.255.255',
    '192.0.2.1',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::10.0.0.1',
    '64:ff9b::10.0.0.1',
    '64:ff9b::a9fe:a9fe',
    '2002:a00:1::1', // 6to4 of 10.0.0.1
    '2001:db8::1',
    'not-an-ip',
    '',
  ])('%s is not public', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2a00:1450::1', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8'])('%s is public', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe('pinnedLookup', () => {
  it('always answers with the validated address, in both callback forms', () => {
    const lookup = pinnedLookup(['8.8.8.8']);
    const single = vi.fn();
    lookup('evil.example', {}, single);
    expect(single).toHaveBeenCalledWith(null, '8.8.8.8', 4);
    const all = vi.fn();
    lookup('evil.example', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: '8.8.8.8', family: 4 }]);
  });

  it('keeps every validated address for Happy Eyeballs and prefers IPv4 in the single form', () => {
    const lookup = pinnedLookup(['2a00:1450::1', '8.8.8.8', '2a00:1450::2']);
    const all = vi.fn();
    lookup('feed.example', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [
      { address: '2a00:1450::1', family: 6 },
      { address: '8.8.8.8', family: 4 },
      { address: '2a00:1450::2', family: 6 },
    ]);
    const single = vi.fn();
    lookup('feed.example', {}, single);
    expect(single).toHaveBeenCalledWith(null, '8.8.8.8', 4);
  });

  it('answers the single form with the first address when there is no IPv4', () => {
    const single = vi.fn();
    pinnedLookup(['2a00:1450::1', '2a00:1450::2'])('feed.example', {}, single);
    expect(single).toHaveBeenCalledWith(null, '2a00:1450::1', 6);
  });
});

describe('request headers', () => {
  it('sends a generic user agent and asks for a calendar', () => {
    expect(FEED_REQUEST_HEADERS['accept']).toBe('text/calendar, */*;q=0.1');
    expect(FEED_REQUEST_HEADERS['user-agent']).toMatch(/^[A-Za-z0-9 ./()+-]+$/);
  });
});

describe('fetchFeed', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the body and connects to the validated address', async () => {
    const { deps, calls } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x.ics': () => new Response(ICS) });
    await expect(fetchFeed('webcal://a.ch/x.ics', deps)).resolves.toBe(ICS);
    expect(calls).toEqual([{ url: 'https://a.ch/x.ics', addresses: ['8.8.8.8'] }]);
  });

  it('hands every validated address of a dual-stack host to the transport', async () => {
    const { deps, calls } = fakeDeps({ 'a.ch': ['2a00:1450::1', '8.8.8.8'] }, { 'https://a.ch/x.ics': () => new Response(ICS) });
    await expect(fetchFeed('https://a.ch/x.ics', deps)).resolves.toBe(ICS);
    expect(calls).toEqual([{ url: 'https://a.ch/x.ics', addresses: ['2a00:1450::1', '8.8.8.8'] }]);
  });

  it('passes a public literal ip host as the only address', async () => {
    const { deps, calls } = fakeDeps({}, { 'https://8.8.8.8/x.ics': () => new Response(ICS) });
    await expect(fetchFeed('https://8.8.8.8/x.ics', deps)).resolves.toBe(ICS);
    expect(calls).toEqual([{ url: 'https://8.8.8.8/x.ics', addresses: ['8.8.8.8'] }]);
  });

  it('rejects a private DNS answer as blocked-address without requesting', async () => {
    const { deps, calls } = fakeDeps({ 'a.ch': ['10.0.0.1'] }, { 'https://a.ch/x.ics': () => new Response(ICS) });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', deps))).toBe('blocked-address');
    expect(calls).toEqual([]);
  });

  it('rejects when any of several DNS answers is private', async () => {
    const { deps, calls } = fakeDeps({ 'a.ch': ['8.8.8.8', '127.0.0.1'] }, { 'https://a.ch/x.ics': () => new Response(ICS) });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', deps))).toBe('blocked-address');
    expect(calls).toEqual([]);
  });

  it('rejects an empty DNS answer', async () => {
    const { deps } = fakeDeps({}, {});
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', deps))).toBe('http-error');
  });

  it('rejects a redirect to a host resolving to the metadata address', async () => {
    const { deps, calls } = fakeDeps(
      { 'a.ch': ['8.8.8.8'], 'evil.ch': ['169.254.169.254'] },
      { 'https://a.ch/x.ics': redirect('https://evil.ch/meta'), 'https://evil.ch/meta': () => new Response(ICS) },
    );
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', deps))).toBe('blocked-address');
    expect(calls.map((c) => c.url)).toEqual(['https://a.ch/x.ics']);
  });

  it('rejects a redirect to a plain-http or odd-port url', async () => {
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x.ics': redirect('http://a.ch/y.ics') });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', deps))).toBe('invalid-url');
    const odd = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x.ics': redirect('https://a.ch:8443/y.ics') });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', odd.deps))).toBe('invalid-url');
  });

  it('resolves a protocol-relative redirect against the current url and re-validates it', async () => {
    const { deps, calls } = fakeDeps(
      { 'a.ch': ['8.8.8.8'], 'evil.example': ['10.0.0.5'], 'ok.example': ['8.8.4.4'] },
      {
        'https://a.ch/x.ics': redirect('//evil.example/x'),
        'https://evil.example/x': () => new Response(ICS),
        'https://a.ch/y.ics': redirect('//ok.example/y'),
        'https://ok.example/y': () => new Response(ICS),
      },
    );
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', deps))).toBe('blocked-address');
    expect(calls.map((c) => c.url)).toEqual(['https://a.ch/x.ics']);
    expect(await fetchFeed('https://a.ch/y.ics', deps)).toBe(ICS);
    expect(calls.map((c) => c.url)).toEqual(['https://a.ch/x.ics', 'https://a.ch/y.ics', 'https://ok.example/y']);
  });

  it('rejects a redirect to a literal private ip', async () => {
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x.ics': redirect('https://2130706433/') });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x.ics', deps))).toBe('blocked-address');
  });

  it('follows up to 3 relative redirects', async () => {
    const { deps, calls } = fakeDeps(
      { 'a.ch': ['8.8.8.8'] },
      {
        'https://a.ch/0': redirect('/1'),
        'https://a.ch/1': redirect('/2'),
        'https://a.ch/2': redirect('https://a.ch/3'),
        'https://a.ch/3': () => new Response(ICS),
      },
    );
    await expect(fetchFeed('https://a.ch/0', deps)).resolves.toBe(ICS);
    expect(calls).toHaveLength(4);
  });

  it('fails on the 4th redirect with http-error', async () => {
    const { deps, calls } = fakeDeps(
      { 'a.ch': ['8.8.8.8'] },
      {
        'https://a.ch/0': redirect('/1'),
        'https://a.ch/1': redirect('/2'),
        'https://a.ch/2': redirect('/3'),
        'https://a.ch/3': redirect('/4'),
        'https://a.ch/4': () => new Response(ICS),
      },
    );
    expect(await codeOfAsync(fetchFeed('https://a.ch/0', deps))).toBe('http-error');
    expect(calls).toHaveLength(4);
  });

  it('fails on a redirect without location', async () => {
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x': () => new Response(null, { status: 301 }) });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x', deps))).toBe('http-error');
  });

  it('maps 404 to http-error', async () => {
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x': () => new Response('nope', { status: 404 }) });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x', deps))).toBe('http-error');
  });

  it('maps a transport failure to http-error', async () => {
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, {});
    expect(await codeOfAsync(fetchFeed('https://a.ch/x', deps))).toBe('http-error');
  });

  it('rejects a body without BEGIN:VCALENDAR as not-a-calendar', async () => {
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x': () => new Response('<html>hi</html>') });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x', deps))).toBe('not-a-calendar');
  });

  it('aborts a streamed body over the size cap with too-large and cancels the stream', async () => {
    let cancelled = false;
    let sent = 0;
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x': () => new Response(body) });
    expect(await codeOfAsync(fetchFeed('https://a.ch/x', deps))).toBe('too-large');
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThanOrEqual(MAX_FEED_BYTES + 2 * chunk.length);
  });

  it('refuses early when content-length exceeds the cap', async () => {
    let pulled = false;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulled = true;
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const { deps } = fakeDeps(
      { 'a.ch': ['8.8.8.8'] },
      { 'https://a.ch/x': () => new Response(body, { headers: { 'content-length': String(MAX_FEED_BYTES + 1) } }) },
    );
    expect(await codeOfAsync(fetchFeed('https://a.ch/x', deps))).toBe('too-large');
    expect(pulled).toBe(false);
    expect(cancelled).toBe(true);
  });

  it('times out after 20 s across the whole exchange', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const deps: FetchDeps = {
      lookup: async () => ['8.8.8.8'],
      request: (_url, _addresses, s) => {
        signal = s;
        return new Promise<Response>(() => undefined);
      },
    };
    const result = codeOfAsync(fetchFeed('https://a.ch/x', deps));
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe('timeout');
    expect(signal?.aborted).toBe(true);
  });

  it('times out while the body trickles in', async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) });
    const { deps } = fakeDeps({ 'a.ch': ['8.8.8.8'] }, { 'https://a.ch/x': () => new Response(body) });
    const result = codeOfAsync(fetchFeed('https://a.ch/x', deps));
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    expect(await result).toBe('timeout');
  });

  it('times out on a hanging DNS lookup', async () => {
    vi.useFakeTimers();
    const deps: FetchDeps = { lookup: () => new Promise<string[]>(() => undefined), request: async () => new Response(ICS) };
    const result = codeOfAsync(fetchFeed('https://a.ch/x', deps));
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    expect(await result).toBe('timeout');
  });
});

describe('errorCodeOf (one helper for the callables and the sync)', () => {
  it('takes a string or numeric code', () => {
    expect(errorCodeOf(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }))).toBe('ETIMEDOUT');
    expect(errorCodeOf({ code: 10 })).toBe('10');
  });
  it('falls back to the error name, never the message', () => {
    expect(errorCodeOf(new TypeError('the url https://a.b/c'))).toBe('TypeError');
    expect(errorCodeOf('a string')).toBe('unknown');
    expect(errorCodeOf(undefined)).toBe('unknown');
    expect(errorCodeOf(null)).toBe('unknown');
  });
});
