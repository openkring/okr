/** Shared by the callable `getAirTraffic` and the air traffic map. */

/** The largest radius adsb.lol answers for (nautical miles). */
export const AIR_TRAFFIC_RADIUS_NM = 250;
export const AIR_TRAFFIC_RADIUS_M = AIR_TRAFFIC_RADIUS_NM * 1852;

/** Requests are snapped to a grid of this many degrees, so that viewers of the same region share one upstream call. */
const GRID_DEG = 2;
const MAX_LAT = 88;

export interface AirTrafficCell { lat: number; lng: number }

/** One aircraft with a known position. Unknown texts are '', unknown numbers null. */
export interface Aircraft {
  hex: string;
  callsign: string;
  registration: string;
  /** ICAO type code, e.g. A320 */
  type: string;
  lat: number;
  lng: number;
  onGround: boolean;
  altitudeFt: number | null;
  speedKn: number | null;
  /** degrees, 0 = north */
  track: number | null;
}

export interface AirTraffic {
  /** the centre of the circle that was asked for */
  center: AirTrafficCell;
  aircraft: Aircraft[];
}

/** The grid point nearest to a position; undefined when it is no position. Longitudes beyond ±180 (a panned map) wrap. */
export function airTrafficCell(lat: unknown, lng: unknown): AirTrafficCell | undefined {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  const snap = (v: number) => Math.round(v / GRID_DEG) * GRID_DEG || 0; // never -0
  const wrapped = ((((snap(lng) + 180) % 360) + 360) % 360) - 180;
  return { lat: Math.max(-MAX_LAT, Math.min(MAX_LAT, snap(lat))), lng: wrapped };
}

export function isSameCell(a: AirTrafficCell | undefined, b: AirTrafficCell | undefined): boolean {
  return !!a && !!b && a.lat === b.lat && a.lng === b.lng;
}
