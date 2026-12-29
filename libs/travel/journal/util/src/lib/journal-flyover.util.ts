import type { TransportMode } from '@okr/shared-models';
import { routeLengthKm } from './journal-map.util';
import { sectionImageKeys } from './journal-section.util';
import { isVideoImage } from './journal-video.util';
import type { FootprintView, ImageView } from './journal-view.util';

/**
 * The flyover of a journal (spec 1.113 phase 2, design 2026-10-24): from the footprints and the photo positions a
 * timeline of legs — each leg ends at a footprint, takes that footprint's transport and gets about the same time,
 * so the whole flight lasts 1–2 minutes however long the trip was. Paths are [lng, lat] (MapLibre order).
 */
export interface FlyStop { key: string; lat: number; lng: number; at: string; thumb?: string; transport?: TransportMode; title: string }
export interface FlyPoint { lat: number; lng: number; at: string }
/** `planned`: a leg to a stop of the plan not yet reached (1.234), drawn dashed and without a thumbnail. */
export interface FlyLeg { to: FlyStop; transport?: TransportMode; path: [number, number][]; durationMs: number; planned?: true }
/** `startPlanned`: the flight starts at plan stop 1 (no footprint yet, 1.234), which has no thumbnail. */
export interface FlyTimeline { start: FlyStop; legs: FlyLeg[]; totalMs: number; startPlanned?: true }

export const OPENING_MS = 4000;
export const CLOSING_MS = 3000;
const LEGS_MS = 100_000;
const LEG_MIN_MS = 800;
const LEG_MAX_MS = 4000;
const TOTAL_MAX_MS = 125_000;
const ARC_STEPS = 48;

const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

/**
 * Points on the great circle from a to b (both [lng, lat]); longitudes are unwrapped so the line never jumps at
 * ±180° (MapLibre draws a longitude of 190 east of the date line).
 */
export function greatCircle(a: [number, number], b: [number, number], steps: number): [number, number][] {
  const [lng1, lat1] = [toRad(a[0]), toRad(a[1])];
  const [lng2, lat2] = [toRad(b[0]), toRad(b[1])];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lng2 - lng1) / 2) ** 2));
  if (d === 0) return [a, b];
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(lat1) * Math.cos(lng1) + B * Math.cos(lat2) * Math.cos(lng2);
    const y = A * Math.cos(lat1) * Math.sin(lng1) + B * Math.cos(lat2) * Math.sin(lng2);
    const z = A * Math.sin(lat1) + B * Math.sin(lat2);
    let lng = toDeg(Math.atan2(y, x));
    const prev = out[out.length - 1]?.[0] ?? a[0];
    while (lng - prev > 180) lng -= 360;
    while (lng - prev < -180) lng += 360;
    out.push([lng, toDeg(Math.atan2(z, Math.sqrt(x * x + y * y)))]);
  }
  out[0] = [a[0], a[1]];
  return out;
}

/** A footprint's StoreDate + 'HH:mm' as a sortable local timestamp; a day without time counts as noon. */
export function stopTime(date: string, time: string): string {
  if (!/^\d{8}$/.test(date)) return '';
  const t = /^\d{2}:\d{2}$/.test(time) ? time : '12:00';
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${t}`;
}

/**
 * The stops and photo points of a journal on the iPad (or the authors' web view): footprints with a position, in
 * travel order, thumbnail = the first photo of its sections, the hero's cover first (the same as its card).
 */
export function flyoverInputOf(footprints: FootprintView[], images: Map<string, ImageView>, thumbUrl: (path: string | undefined) => string):
  { stops: FlyStop[]; points: FlyPoint[] } {
  const stops = footprints
    .filter((f) => f.latitude !== undefined && f.longitude !== undefined)
    .map((f): FlyStop => {
      const first = f.sections.flatMap((s) => sectionImageKeys(s)).map((k) => images.get(k)).find((i) => i !== undefined && !isVideoImage(i));
      return {
        key: f.key, lat: f.latitude as number, lng: f.longitude as number, at: stopTime(f.date, f.time), title: f.title,
        transport: f.transport, thumb: thumbUrl(first?.path400) || undefined,
      };
    });
  const points = [...images.values()]
    .filter((i) => !isVideoImage(i) && i.latitude !== undefined && i.longitude !== undefined && !(i.latitude === 0 && i.longitude === 0))
    .map((i): FlyPoint => ({ lat: i.latitude as number, lng: i.longitude as number, at: i.takenAt ?? '' }));
  return { stops, points };
}

const kmBetween = (a: FlyPoint | FlyStop, b: FlyPoint | FlyStop): number => routeLengthKm([[a.lat, a.lng], [b.lat, b.lng]]);

/**
 * The other sides of the flights around the leg to `stops[i]`: where the last flight before it started and the next one
 * after it lands. A footprint without a time counts as noon, so a photo from there can fall into a leg on foot, which
 * would then walk over the ocean and back.
 */
function beyondFlights(stops: FlyStop[], i: number): FlyStop[] {
  const before = stops.slice(0, i).map((s) => s.transport).lastIndexOf('plane');
  const after = stops.findIndex((s, j) => j > i && s.transport === 'plane');
  return [...(before > 0 ? [stops[before - 1]] : []), ...(after > 0 ? [stops[after]] : [])];
}

/**
 * The legs between consecutive stops (stops in travel order). A plane leg is a great-circle arc; any other leg
 * follows the photo positions taken after the previous stop and up to this one, without those nearer to the
 * other side of a flight (`beyondFlights`). Each leg gets
 * `clamp(100 s / legs, 0.8 s, 4 s)`; the two-minute limit wins over the floor on very long trips.
 * `planAhead` (1.234): the planned stops not yet reached, flown after the last real stop (or alone, from plan stop 1,
 * before any footprint exists) — straight legs (arcs by plane) of the minimum leg time, inside the same limit.
 */
export function flyoverTimeline(stops: FlyStop[], points: FlyPoint[], planAhead: FlyStop[] = []): FlyTimeline | undefined {
  if (stops.length + planAhead.length < 2) return undefined;
  const dated = points.filter((p) => p.at !== '').sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const count = Math.max(0, stops.length - 1);
  const planCount = stops.length > 0 ? planAhead.length : planAhead.length - 1;
  let perLeg = count > 0 ? Math.round(Math.min(LEG_MAX_MS, Math.max(LEG_MIN_MS, LEGS_MS / count))) : 0;
  let planLeg = LEG_MIN_MS;
  const budget = TOTAL_MAX_MS - OPENING_MS - CLOSING_MS;
  if (perLeg * count + planLeg * planCount > budget) {
    const scale = budget / (perLeg * count + planLeg * planCount);
    perLeg = Math.floor(perLeg * scale);
    planLeg = Math.floor(planLeg * scale);
  }
  const legs: FlyLeg[] = [];
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1];
    const to = stops[i];
    const ends: [number, number][] = [[from.lng, from.lat], [to.lng, to.lat]];
    let path: [number, number][];
    if (to.transport === 'plane') {
      path = greatCircle(ends[0], ends[1], ARC_STEPS);
    } else {
      const beyond = beyondFlights(stops, i);
      const onLeg = (p: FlyPoint) => beyond.every((far) => Math.min(kmBetween(p, from), kmBetween(p, to)) <= kmBetween(p, far));
      const between = from.at && to.at ? dated.filter((p) => p.at > from.at && p.at <= `${to.at}￿` && onLeg(p)) : [];
      path = [ends[0], ...between.map((p) => [p.lng, p.lat] as [number, number]), ends[1]];
    }
    legs.push({ to, transport: to.transport, path, durationMs: perLeg });
  }
  const route = [...stops.slice(-1), ...planAhead];
  for (let i = 1; i < route.length; i++) {
    const from = route[i - 1];
    const to = route[i];
    const ends: [number, number][] = [[from.lng, from.lat], [to.lng, to.lat]];
    const path = to.transport === 'plane' ? greatCircle(ends[0], ends[1], ARC_STEPS) : ends;
    legs.push({ to, transport: to.transport, path, durationMs: planLeg, planned: true });
  }
  return { start: stops[0] ?? planAhead[0], ...(stops.length === 0 ? { startPlanned: true as const } : {}), legs, totalMs: OPENING_MS + CLOSING_MS + perLeg * count + planLeg * planCount };
}

/**
 * Whether a flyover would draw the same map: stops, route and plan by value. A photo counts by its path, as its signature
 * changes every few hours; what the map does not draw (times, the text of a plan stop's card) does not count.
 */
export function sameFlight(a: { timeline?: FlyTimeline; plan?: object }, b: { timeline?: FlyTimeline; plan?: object }): boolean {
  const drawn = (flight: object) => JSON.stringify(flight, (key, value: unknown) => {
    if (key === 'at' || key === 'detail') return undefined;
    return key === 'thumb' && typeof value === 'string' ? value.split('?')[0] : value;
  });
  return drawn(a) === drawn(b);
}
