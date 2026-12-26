import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  class AddressNotFoundError extends Error {}
  return {
    AddressNotFoundError,
    download: vi.fn(),
    openBuffer: vi.fn(),
    city: vi.fn(),
  };
});

vi.mock('@maxmind/geoip2-node', () => ({
  AddressNotFoundError: h.AddressNotFoundError,
  Reader: { openBuffer: h.openBuffer },
}));
// the GeoLite2 files live in the private bucket only (EULA: no redistribution; the default bucket is public via imgix)
vi.mock('firebase-admin/storage', () => ({ getStorage: () => { throw new Error('default bucket must not be used'); } }));
vi.mock('../_storage/private-bucket', () => ({ privateBucket: () => ({ file: (path: string) => ({ download: () => h.download(path) }) }) }));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

import { CITY_LOAD_TIMEOUT_MS, CITY_RETRY_AFTER_MS, GEO_CITY_PATH, cityLookup, resetCityCache } from './geo-city';

const IP = '203.0.113.7';
const UNKNOWN = { city: '', country: '' };
const RECORD = {
  city: { names: { en: 'Zurich', de: 'Zürich' } },
  country: { isoCode: 'CH' },
  location: { latitude: 47.37, longitude: 8.54 },
};

beforeEach(() => {
  resetCityCache();
  vi.clearAllMocks();
  h.download.mockResolvedValue([Buffer.from('mmdb')]);
  h.openBuffer.mockReturnValue({ city: h.city });
  h.city.mockReturnValue(RECORD);
});
afterEach(() => { vi.useRealTimers(); });

describe('cityLookup', () => {
  it('returns the German city name, the country and the coordinates', async () => {
    expect(await cityLookup(IP)).toEqual({ city: 'Zürich', country: 'CH', latitude: 47.37, longitude: 8.54 });
    expect(h.download).toHaveBeenCalledWith(GEO_CITY_PATH);
  });

  it('falls back to the English city name', async () => {
    h.city.mockReturnValue({ ...RECORD, city: { names: { en: 'Zurich' } } });
    expect((await cityLookup(IP))?.city).toBe('Zurich');
  });

  it('leaves unknown coordinates out instead of storing undefined', async () => {
    h.city.mockReturnValue({ country: { isoCode: 'CH' } });
    expect(await cityLookup(IP)).toStrictEqual({ city: '', country: 'CH' });
  });

  it('returns empty strings for an address the database does not know', async () => {
    h.city.mockImplementation(() => { throw new h.AddressNotFoundError('nope'); });
    expect(await cityLookup(IP)).toEqual(UNKNOWN);
  });

  it.each(['', 'unknown', '10.0.0.1', '192.168.1.1', '127.0.0.1', '::1', 'fe80::1', '999.1.1.1', 'bogus', '2001:db8::1%eth0'])(
    'knows %j as unknown for good, without the database',
    async (ip) => {
      h.download.mockRejectedValue(new Error('No such object'));
      expect(await cityLookup(ip)).toEqual(UNKNOWN);
      expect(h.download).not.toHaveBeenCalled();
    },
  );

  it('shares one download between parallel calls and keeps the reader', async () => {
    await Promise.all([cityLookup(IP), cityLookup('203.0.113.8'), cityLookup('203.0.113.9')]);
    await cityLookup(IP);
    expect(h.download).toHaveBeenCalledTimes(1);
    expect(h.openBuffer).toHaveBeenCalledTimes(1);
  });

  it('returns undefined when the download fails, and tries again only after a pause', async () => {
    vi.useFakeTimers();
    h.download.mockRejectedValue(new Error('No such object'));
    for (let i = 0; i < 5; i++) expect(await cityLookup(IP)).toBeUndefined();
    expect(h.download).toHaveBeenCalledTimes(1);
    h.download.mockResolvedValue([Buffer.from('mmdb')]);
    await vi.advanceTimersByTimeAsync(CITY_RETRY_AFTER_MS - 1);
    expect(await cityLookup(IP)).toBeUndefined();
    expect(h.download).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await cityLookup(IP))?.country).toBe('CH');
    expect(h.download).toHaveBeenCalledTimes(2);
  });

  it('tries a timed-out load again after the pause', async () => {
    vi.useFakeTimers();
    h.download.mockReturnValueOnce(new Promise(() => undefined)); // never settles
    const first = cityLookup(IP);
    await vi.advanceTimersByTimeAsync(CITY_LOAD_TIMEOUT_MS);
    expect(await first).toBeUndefined();
    await vi.advanceTimersByTimeAsync(CITY_RETRY_AFTER_MS);
    expect((await cityLookup(IP))?.country).toBe('CH');
    expect(h.download).toHaveBeenCalledTimes(2);
  });

  it('returns undefined for a broken database file', async () => {
    h.openBuffer.mockImplementation(() => { throw new Error('invalid database'); });
    expect(await cityLookup(IP)).toBeUndefined();
  });

  it('gives up after the load timeout without starting a second download', async () => {
    vi.useFakeTimers();
    h.download.mockReturnValue(new Promise(() => undefined)); // never settles
    const first = Promise.all([cityLookup(IP), cityLookup('203.0.113.8')]);
    await vi.advanceTimersByTimeAsync(CITY_LOAD_TIMEOUT_MS);
    expect(await first).toEqual([undefined, undefined]);
    expect(await cityLookup(IP)).toBeUndefined();
    expect(h.download).toHaveBeenCalledTimes(1);
  });

  it('keeps a download that finishes after the timeout', async () => {
    vi.useFakeTimers();
    let finish: (value: [Buffer]) => void = () => undefined;
    h.download.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const first = cityLookup(IP);
    await vi.advanceTimersByTimeAsync(CITY_LOAD_TIMEOUT_MS);
    expect(await first).toBeUndefined();
    finish([Buffer.from('mmdb')]);
    await vi.advanceTimersByTimeAsync(0);
    expect((await cityLookup(IP))?.country).toBe('CH');
    expect(h.download).toHaveBeenCalledTimes(1);
  });

  it('returns undefined, not empty strings, on an unexpected reader error and logs no address', async () => {
    h.city.mockImplementation(() => { throw new TypeError(`${IP} is not valid`); });
    expect(await cityLookup(IP)).toBeUndefined();
    expect(JSON.stringify(log.warn.mock.calls)).toContain('TypeError');
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(IP);
  });

  it('logs a failed download without the address', async () => {
    h.download.mockRejectedValue(new Error('No such object'));
    await cityLookup(IP);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(IP);
  });
});
