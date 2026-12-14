import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  class AddressNotFoundError extends Error {}
  return {
    AddressNotFoundError,
    download: vi.fn(),
    openBuffer: vi.fn(),
    country: vi.fn(),
    asn: vi.fn(),
  };
});

vi.mock('@maxmind/geoip2-node', () => ({
  AddressNotFoundError: h.AddressNotFoundError,
  Reader: { openBuffer: h.openBuffer },
}));
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: () => ({ download: h.download }) }) }),
}));
vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { EMPTY_GEO, clientIpOf, geoLookup, resetGeoCache } from './geo';

beforeEach(() => {
  resetGeoCache();
  vi.clearAllMocks();
  h.download.mockResolvedValue([Buffer.from('mmdb')]);
  h.openBuffer.mockReturnValue({ country: h.country, asn: h.asn });
});

describe('clientIpOf', () => {
  it('takes the first forwarded address', () => {
    expect(clientIpOf({ headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } })).toBe('203.0.113.7');
  });
  it('takes the first entry of an array header', () => {
    expect(clientIpOf({ headers: { 'x-forwarded-for': ['2.2.2.2, 3.3.3.3'] } })).toBe('2.2.2.2');
  });
  it('falls back to ip', () => {
    expect(clientIpOf({ headers: {}, ip: '4.4.4.4' })).toBe('4.4.4.4');
  });
  it('falls back to unknown', () => {
    expect(clientIpOf({ headers: {} })).toBe('unknown');
  });
});

describe('geoLookup', () => {
  it('returns empty geo for private and loopback addresses', async () => {
    h.country.mockImplementation(() => { throw new h.AddressNotFoundError('nope'); });
    h.asn.mockImplementation(() => { throw new h.AddressNotFoundError('nope'); });
    expect(await geoLookup('10.0.0.1')).toEqual(EMPTY_GEO);
    expect(await geoLookup('::1')).toEqual(EMPTY_GEO);
  });

  it('returns empty geo when the database file is missing', async () => {
    h.download.mockRejectedValue(new Error('No such object'));
    expect(await geoLookup('203.0.113.7')).toEqual(EMPTY_GEO);
  });

  it('maps a Swiss record', async () => {
    h.country.mockReturnValue({ country: { isoCode: 'CH' } });
    h.asn.mockReturnValue({ autonomousSystemNumber: 3303, autonomousSystemOrganization: 'Swisscom' });
    expect(await geoLookup('203.0.113.7')).toEqual({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' });
  });

  it('keeps the country when only the asn is unknown', async () => {
    h.country.mockReturnValue({ country: { isoCode: 'DE' } });
    h.asn.mockImplementation(() => { throw new h.AddressNotFoundError('nope'); });
    expect(await geoLookup('203.0.113.7')).toEqual({ country: 'DE', asn: 0, asnOrg: '' });
  });

  it('never throws on an unexpected reader error', async () => {
    h.country.mockImplementation(() => { throw new Error('corrupt'); });
    h.asn.mockReturnValue({});
    expect(await geoLookup('bogus')).toEqual(EMPTY_GEO);
  });

  it('loads the databases once per instance', async () => {
    h.country.mockReturnValue({ country: { isoCode: 'CH' } });
    h.asn.mockReturnValue({});
    await geoLookup('203.0.113.7');
    await geoLookup('203.0.113.8');
    expect(h.download).toHaveBeenCalledTimes(2); // country + asn, once
  });

  it('does not hit storage again right after a failed load', async () => {
    h.download.mockRejectedValue(new Error('No such object'));
    await geoLookup('203.0.113.7');
    const calls = h.download.mock.calls.length;
    await geoLookup('203.0.113.8');
    expect(h.download).toHaveBeenCalledTimes(calls);
  });
});
