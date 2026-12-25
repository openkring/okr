import { beforeEach, describe, expect, it, vi } from 'vitest';

const gatewayFetch = vi.hoisted(() => vi.fn());
vi.mock('../http', () => ({ gatewayFetch }));
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'k3y\n' }) }));

import { airTrafficAdapter, aircraftFromBody } from './air-traffic';

const ctx = { tenantId: 'bkg', uid: 'u1', isAdmin: false };

describe('aircraftFromBody', () => {
  it('maps an aircraft in flight', () => {
    expect(aircraftFromBody({ ac: [{ hex: '4b1234', flight: 'SWR123  ', r: 'HB-JCA', t: 'BCS3', lat: 47.4, lon: 8.5, alt_baro: 12000, gs: 310.4, track: 91.2 }] })).toEqual([
      { hex: '4b1234', callsign: 'SWR123', registration: 'HB-JCA', type: 'BCS3', lat: 47.4, lng: 8.5, onGround: false, altitudeFt: 12000, speedKn: 310.4, track: 91.2 },
    ]);
  });

  it('recognises an aircraft on the ground and never yields undefined', () => {
    const [a] = aircraftFromBody({ ac: [{ hex: 'a', lat: 0, lon: 0, alt_baro: 'ground', true_heading: 10 }] });
    expect(a).toMatchObject({ onGround: true, altitudeFt: null, speedKn: null, track: 10, callsign: '', registration: '', type: '' });
    expect(Object.values(a)).not.toContain(undefined);
  });

  it('leaves out entries without a position and survives a malformed body', () => {
    expect(aircraftFromBody({ ac: [{ hex: 'a' }, { hex: 'b', lat: 1, lon: null }] })).toEqual([]);
    expect(aircraftFromBody({ ac: null })).toEqual([]);
    expect(aircraftFromBody(undefined)).toEqual([]);
  });
});

describe('airTrafficAdapter', () => {
  beforeEach(() => gatewayFetch.mockReset());

  it('stays within what adsb.lol was told: 1000 calls a day, one shared cache', () => {
    expect(airTrafficAdapter).toMatchObject({ dailyCap: 1000, scope: 'shared', requiresAuth: true });
  });

  it('asks for the grid point with the key in a header, without retries', async () => {
    gatewayFetch.mockResolvedValue({ data: { ac: [], now: Date.parse('2026-12-25T12:00:00Z') } });
    const cell = airTrafficAdapter.normalizeParams?.({ lat: 46.8, lng: 8.2, junk: 1 }) ?? null;
    const raw = await airTrafficAdapter.fetch(cell, ctx);
    expect(raw).toEqual({ aircraft: [], at: '2026-12-25T12:00:00.000Z' });
    expect(gatewayFetch).toHaveBeenCalledWith('https://api.adsb.lol/v2/point/46/8/250', expect.objectContaining({ headers: { 'x-api-key': 'k3y' }, maxRetries: 0 }));
    expect(airTrafficAdapter.map(raw, cell)).toEqual({ center: { lat: 46, lng: 8 }, aircraft: [] });
  });

  it('refuses a request without a position before calling out', async () => {
    await expect(airTrafficAdapter.fetch(airTrafficAdapter.normalizeParams?.({}) ?? null, ctx)).rejects.toThrow(/lat and lng/);
    expect(gatewayFetch).not.toHaveBeenCalled();
  });
});
