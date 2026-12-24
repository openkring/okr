import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { limitStartupLookup, STARTUP_LOOKUP_LIMIT_MS, wasStartupLookupAborted, type FetchHost } from './startup-lookup-limit';

const LOOKUP = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=k';
const TOKEN = 'https://securetoken.googleapis.com/v1/token?key=k';

/** A fetch that never answers, but rejects when its signal aborts, as the browser's does. */
function hangingFetch() {
  return vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
}

describe('limitStartupLookup', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('aborts a hanging account check at the limit, not before', async () => {
    const host: FetchHost = { fetch: hangingFetch() };
    limitStartupLookup(host);
    const failed = vi.fn();
    void host.fetch(LOOKUP, { method: 'POST' }).catch(failed);

    await vi.advanceTimersByTimeAsync(STARTUP_LOOKUP_LIMIT_MS - 1);
    expect(failed).not.toHaveBeenCalled();
    expect(wasStartupLookupAborted()).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledOnce();
    expect(wasStartupLookupAborted()).toBe(true);
  });

  it('keeps the request options of the SDK', () => {
    const original = hangingFetch();
    const host: FetchHost = { fetch: original };
    limitStartupLookup(host);
    void host.fetch(LOOKUP, { method: 'POST', body: '{}' });
    expect(original.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{}' });
  });

  it('also ends a response whose body never arrives', async () => {
    let signal: AbortSignal | null | undefined;
    const host: FetchHost = {
      fetch: vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal;
        return Promise.resolve(new Response());
      }),
    };
    limitStartupLookup(host);
    await host.fetch(LOOKUP);
    await vi.advanceTimersByTimeAsync(STARTUP_LOOKUP_LIMIT_MS);
    expect(signal?.aborted).toBe(true);
  });

  it('passes other requests through unchanged, the token renewal included', () => {
    const original = hangingFetch();
    const host: FetchHost = { fetch: original };
    limitStartupLookup(host);
    const init = { method: 'POST' };
    void host.fetch(TOKEN, init);
    expect(original.mock.calls[0]).toEqual([TOKEN, init]);
    expect(original.mock.calls[0][1]).toBe(init);
  });

  it('recognises URL and Request inputs', () => {
    const original = hangingFetch();
    const host: FetchHost = { fetch: original };
    limitStartupLookup(host);
    void host.fetch(new URL(LOOKUP));
    void host.fetch(new Request(LOOKUP));
    expect(original.mock.calls.every(call => call[1]?.signal instanceof AbortSignal)).toBe(true);
  });

  it('restores fetch and cancels the limit on release', async () => {
    const original = hangingFetch();
    const host: FetchHost = { fetch: original };
    const release = limitStartupLookup(host);
    const failed = vi.fn();
    void host.fetch(LOOKUP).catch(failed);
    release();
    await vi.advanceTimersByTimeAsync(STARTUP_LOOKUP_LIMIT_MS * 2);
    expect(host.fetch).toBe(original);
    expect(failed).not.toHaveBeenCalled();
    expect(wasStartupLookupAborted()).toBe(false);
  });

  it('leaves a later wrapper in place and only passes through after the release', () => {
    const original = hangingFetch();
    const host: FetchHost = { fetch: original };
    const release = limitStartupLookup(host);
    const ours = host.fetch;
    const later: typeof fetch = (input, init) => ours(input, init);
    host.fetch = later;
    release();
    expect(host.fetch).toBe(later);
    void host.fetch(LOOKUP);
    expect(original.mock.calls[0][1]?.signal).toBeUndefined();
  });
});
