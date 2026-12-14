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
  it('takes the rightmost public forwarded address', () => {
    expect(clientIpOf({ headers: { 'x-forwarded-for': '198.51.100.9, 203.0.113.7' } })).toBe('203.0.113.7');
  });
  it('skips a private trailing hop', () => {
    expect(clientIpOf({ headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } })).toBe('203.0.113.7');
  });
  it('joins a repeated header in order', () => {
    expect(clientIpOf({ headers: { 'x-forwarded-for': ['198.51.100.9', '203.0.113.7'] } })).toBe('203.0.113.7');
  });
  it('falls back to ip when no hop is public', () => {
    expect(clientIpOf({ headers: { 'x-forwarded-for': '10.0.0.1' }, ip: '4.4.4.4' })).toBe('4.4.4.4');
    expect(clientIpOf({ headers: {}, ip: '4.4.4.4' })).toBe('4.4.4.4');
  });
  it('falls back to unknown when nothing is usable', () => {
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

  it('returns country when only the ASN database is missing', async () => {
    let n = 0;
    h.download.mockImplementation(async () => { if (n++ === 1) throw new Error('No such object'); return [Buffer.from('mmdb')]; });
    h.country.mockReturnValue({ country: { isoCode: 'CH' } });
    expect(await geoLookup('203.0.113.7')).toEqual({ country: 'CH', asn: 0, asnOrg: '' });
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
