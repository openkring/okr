import { distanceKm } from '@okr/shared-util-core';

import type { FlyPoint, FlyStop } from './journal-flyover.util';
import { flyoverTimeline } from './journal-flyover.util';

/**
 * The 3D view of a journal (Google Photorealistic 3D, spec 1.126 §7.4): where the camera stands at each footprint and which
 * line it draws. Pure values; the map element itself lives in `JournalMap3d` (travel-journal-ui).
 */
export interface Map3dPoint { lat: number; lng: number }
/** A camera of Google's 3D map: it looks at `center` from `range` metres away; altitudes are metres above sea level. */
export interface Map3dCamera { center: Map3dPoint & { altitude: number }; range: number; tilt: number; heading: number }
export interface Map3dStop extends Map3dPoint { key: string; title: string }

/** Close enough to see the place, far enough for the hills around it. */
const RANGE_M = 4000;
const TILT = 65;
/** Without a ground height the camera could end up inside a mountain: stay well above the highest one and look down more. */
const SAFE_RANGE_M = 20_000;
const SAFE_TILT = 45;
/** Footprints closer together than this are one stop of the journey: flying 50 m takes as long and shows nothing new. */
const SAME_PLACE_KM = 0.2;

const toRad = (d: number): number => (d * Math.PI) / 180;

/** Longitudes of a great circle may run past ±180° (`greatCircle`); Google expects them inside. */
export function wrapLng(lng: number): number {
  return lng >= -180 && lng <= 180 ? lng : ((((lng + 180) % 360) + 360) % 360) - 180;
}

/** The compass direction (0–360°, 0 = north) in which `to` lies seen from `from`. */
export function bearingOf(from: Map3dPoint, to: Map3dPoint): number {
  const dLng = toRad(to.lng - from.lng);
  const [a, b] = [toRad(from.lat), toRad(to.lat)];
  const y = Math.sin(dLng) * Math.cos(b);
  const x = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** The camera at each stop, looking in the direction of travel; `heights` are ground heights, missing ones keep a safe distance. */
export function map3dCameras(stops: Map3dPoint[], heights: (number | null | undefined)[]): Map3dCamera[] {
  let heading = 0;
  return stops.map((stop, i) => {
    // at the first stop towards the next one; a stop at the same place keeps the direction
    const [from, to] = i === 0 ? [stop, stops.find((s) => distanceKm(stop, s) >= SAME_PLACE_KM) ?? stop] : [stops[i - 1], stop];
    if (distanceKm(from, to) >= SAME_PLACE_KM) heading = bearingOf(from, to);
    const height = heights[i];
    const known = typeof height === 'number' && Number.isFinite(height);
    return {
      center: { lat: stop.lat, lng: stop.lng, altitude: known ? Math.max(0, height) : 0 },
      range: known ? RANGE_M : SAFE_RANGE_M, tilt: known ? TILT : SAFE_TILT, heading,
    };
  });
}

/** The stops the journey flies to (indexes): footprints at the place just visited are skipped. */
export function map3dTour(stops: Map3dPoint[]): number[] {
  const tour: number[] = [];
  stops.forEach((stop, i) => {
    const last = tour[tour.length - 1];
    if (last === undefined || distanceKm(stops[last], stop) >= SAME_PLACE_KM) tour.push(i);
  });
  return tour;
}

/** The travelled line: the legs of the flyover (great circles for flights, photo positions in between) as one path. */
export function map3dPath(stops: FlyStop[], points: FlyPoint[]): Map3dPoint[] {
  const legs = flyoverTimeline(stops, points)?.legs ?? [];
  return legs.flatMap((leg, i) => (i === 0 ? leg.path : leg.path.slice(1))).map(([lng, lat]) => ({ lat, lng: wrapLng(lng) }));
}

/** The terrain lookup takes 2 to 100 points a call (`getTerrainElevations`). */
const MAX_POINTS = 100;
/** The map opens without heights (from further away) rather than late. */
const HEIGHTS_TIMEOUT_MS = 6000;

/** Ground heights of the stops; unknown ones, an error or a slow answer give null. */
export async function groundHeights(lookup: (points: Map3dPoint[]) => Promise<{ alts: (number | null)[] }>, stops: Map3dPoint[]): Promise<(number | null)[]> {
  const chunks: Map3dPoint[][] = [];
  for (let i = 0; i < stops.length; i += MAX_POINTS) chunks.push(stops.slice(i, i + MAX_POINTS).map(({ lat, lng }) => ({ lat, lng })));
  const unknown = (chunk: Map3dPoint[]): null[] => chunk.map(() => null);
  const parts = await Promise.all(chunks.map(async (chunk) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null[]>((resolve) => { timer = setTimeout(() => resolve(unknown(chunk)), HEIGHTS_TIMEOUT_MS); });
    const answer = lookup(chunk.length === 1 ? [chunk[0], chunk[0]] : chunk)
      .then(({ alts }) => chunk.map((_, i) => alts[i] ?? null), () => unknown(chunk));
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }));
  return parts.flat();
}
