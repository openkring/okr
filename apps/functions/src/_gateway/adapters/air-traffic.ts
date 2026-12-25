// apps/functions/src/_gateway/adapters/air-traffic.ts
//
// All aircraft around a point for the air traffic map (`getAirTraffic`): adsb.lol's keyed API.
//
// Terms given to adsb.lol with the key request (2026-12-25) — keep them true:
//  - at most 1,000 requests a day (`dailyCap`, no retries), one server-side client, answers cached ~2 minutes and shared;
//  - only the latest answer per region is kept: no history, no merging with other aircraft data (ODbL share-alike);
//  - the map always shows the attribution with a link to the licence;
//  - on for bkg only; contact adsb.lol before the `mobility` block is opened to another tenant.
// The key expires on 2027-12-25.
//
// scope: 'shared'. The request carries a grid point, nothing about the viewer.

import { defineSecret } from 'firebase-functions/params';
import { HttpsError } from 'firebase-functions/v2/https';
import { AIR_TRAFFIC_RADIUS_NM, airTrafficCell, type Aircraft, type AirTraffic, type AirTrafficCell } from '@okr/mobility-flighttracker-util';
import type { ProviderAdapter } from '../provider';
import { gatewayFetch } from '../http';

const adsbLolApiKey = defineSecret('ADSBLOL_APIKEY');
const BASE_URL = 'https://api.adsb.lol';
/** keeps a cache document far below Firestore's 1 MB; the busiest regions have well under this */
const MAX_AIRCRAFT = 2000;

/** The fields used of an entry of `ac` (https://api.adsb.lol/api/openapi.json, V2Response_AcItem). */
export interface AdsbLolAircraft {
  hex?: string;
  flight?: string | null;
  r?: string | null;
  t?: string | null;
  lat?: number | null;
  lon?: number | null;
  alt_baro?: number | string | null;
  alt_geom?: number | null;
  gs?: number | null;
  track?: number | null;
  true_heading?: number | null;
}
export interface AdsbLolBody { ac?: AdsbLolAircraft[] | null; now?: number }

export interface AirTrafficRaw { aircraft: Aircraft[]; at: string }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Selects and renames the fields the map shows; entries without a position are left out. */
export function aircraftFromBody(body: AdsbLolBody | undefined): Aircraft[] {
  const rows = Array.isArray(body?.ac) ? body.ac : [];
  const result: Aircraft[] = [];
  for (const row of rows) {
    const lat = num(row?.lat);
    const lng = num(row?.lon);
    if (lat === null || lng === null) continue;
    const onGround = row.alt_baro === 'ground';
    result.push({
      hex: str(row.hex),
      callsign: str(row.flight),
      registration: str(row.r),
      type: str(row.t),
      lat,
      lng,
      onGround,
      altitudeFt: onGround ? null : num(row.alt_baro) ?? num(row.alt_geom),
      speedKn: num(row.gs),
      track: num(row.track) ?? num(row.true_heading),
    });
    if (result.length >= MAX_AIRCRAFT) break;
  }
  return result;
}

export const airTrafficAdapter: ProviderAdapter<AirTrafficCell | null, AirTrafficRaw, AirTraffic> = {
  id: 'air-traffic',
  baseUrl: BASE_URL,
  secrets: [adsbLolApiKey],
  scope: 'shared',
  // a little less than the client's 2 minutes, so that its next refresh really gets new positions
  ttlSeconds: 110,
  requiresAuth: true,
  windowLimit: { limit: 20, windowMs: 60_000 },
  dailyCap: 1000,
  normalizeParams(data) {
    const p = (data ?? {}) as Record<string, unknown>;
    return airTrafficCell(p['lat'], p['lng']) ?? null;
  },
  attribution: { provider: 'adsb.lol', url: 'https://www.adsb.lol', licence: 'ODbL 1.0' },
  async fetch(cell) {
    if (!cell) throw new HttpsError('invalid-argument', 'lat and lng are required');
    const res = await gatewayFetch<AdsbLolBody>(`${BASE_URL}/v2/point/${cell.lat}/${cell.lng}/${AIR_TRAFFIC_RADIUS_NM}`, {
      method: 'GET',
      headers: { 'x-api-key': adsbLolApiKey.value().trim() },
      maxRetries: 0, // every attempt counts against the daily limit
    });
    return { aircraft: aircraftFromBody(res.data), at: new Date(num(res.data?.now) ?? Date.now()).toISOString() };
  },
  map: (raw, cell) => ({ center: cell ?? { lat: 0, lng: 0 }, aircraft: raw.aircraft }),
  sourceTimestamp: (raw) => raw.at,
};
