import { describe, expect, it, vi } from 'vitest';
import { makeInfomaniakProbe, parseInfomaniakReachability, withInfomaniak } from './infomaniak-status';

describe('parseInfomaniakReachability', () => {
  it('is ok when the list call worked', () => {
    expect(parseInfomaniakReachability({ ok: true })).toEqual({ level: 'ok' });
  });
  it('is unknown, not an error, while no hosting is configured', () => {
    expect(parseInfomaniakReachability({ notConfigured: true })).toEqual({ level: 'unknown', detail: 'nicht eingerichtet' });
  });
  it('is down with the code when the call failed', () => {
    expect(parseInfomaniakReachability({ error: '401' })).toEqual({ level: 'down', detail: 'Fehler 401' });
  });
  it('is unknown without a probe', () => {
    expect(parseInfomaniakReachability(undefined)).toEqual({ level: 'unknown' });
  });
});

describe('withInfomaniak', () => {
  it('adds the row and keeps the others', () => {
    const result = withInfomaniak({ checkedAt: 'x', services: { a: { parts: {} } } }, { ok: true });
    expect(result.services['a']).toEqual({ parts: {} });
    expect(result.services['infomaniak']).toEqual({ parts: { Erreichbarkeit: { level: 'ok' } } });
  });
});

describe('makeInfomaniakProbe', () => {
  const make = (list: () => Promise<unknown>, hostingId = '42') => {
    const deps = { readHostingId: vi.fn(async () => hostingId), listRedirections: vi.fn(list), logFailure: vi.fn() };
    return { deps, probe: makeInfomaniakProbe(deps) };
  };

  it('memoises a success for 5 minutes', async () => {
    const { deps, probe } = make(async () => []);
    expect(await probe(0)).toEqual({ ok: true });
    await probe(299_000);
    expect(deps.listRedirections).toHaveBeenCalledTimes(1);
    await probe(300_000);
    expect(deps.listRedirections).toHaveBeenCalledTimes(2);
  });

  it('memoises a failure for 60 seconds, with the status code', async () => {
    const { deps, probe } = make(async () => { throw Object.assign(new Error('x'), { status: 503 }); });
    expect(await probe(0)).toEqual({ error: '503' });
    expect(await probe(59_000)).toEqual({ error: '503' });
    expect(deps.listRedirections).toHaveBeenCalledTimes(1);
    await probe(60_000);
    expect(deps.listRedirections).toHaveBeenCalledTimes(2);
    expect(deps.logFailure).toHaveBeenCalledTimes(2);
  });

  it('reports an empty hosting id as not configured without calling the provider', async () => {
    const { deps, probe } = make(async () => [], '  ');
    expect(await probe(0)).toEqual({ notConfigured: true });
    expect(deps.listRedirections).not.toHaveBeenCalled();
  });
});
