import { PlannedStop, TRANSPORT_MODES, TransportMode } from '@okr/shared-models';

/** The longest note a planned stop keeps (guests read it on the map). */
export const PLAN_NOTE_MAX = 500;
/** The most stops a plan keeps: an expedition has a few dozen; the cap bounds the journal record. */
export const PLAN_MAX_STOPS = 200;
/** The largest latitude / longitude a planned stop may have, in decimal degrees (south and west are negative). */
export const PLAN_LATITUDE_MAX = 90;
export const PLAN_LONGITUDE_MAX = 180;

/** True for a finite number within ±limit: an emptied field (null) or a typed «e» (NaN) is not a coordinate. */
export function isCoordinate(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;
}

/** A point of a planned stop as the plan form and the map picker pass it. */
export interface PlanPosition { lat: number; lng: number }

/** Decimal places kept from a map tap: 5 is about a metre, finer than any tap. */
const TAP_DECIMALS = 1e5;

/**
 * The position of a tap on the map picker: the longitude wrapped into -180…180 (a map panned across the date line
 * reports 190° for -170°), both rounded to about a metre, the latitude clamped to the poles.
 */
export function tappedPosition(lat: number, lng: number): PlanPosition {
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  const round = (v: number): number => Math.round(v * TAP_DECIMALS) / TAP_DECIMALS || 0; // || 0: no -0
  return { lat: round(Math.max(-PLAN_LATITUDE_MAX, Math.min(PLAN_LATITUDE_MAX, lat))), lng: round(wrapped) };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const transportOf = (v: unknown): TransportMode | undefined => (TRANSPORT_MODES as unknown[]).includes(v) ? v as TransportMode : undefined;
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * The plan of a journal as stored, sanitised (1.234): an absent or malformed value reads as no plan; a stop without a
 * string key or finite coordinates is dropped, as is a repeated key; an unknown transport and non-string optional
 * fields are left out. Order is kept — it is the travel order.
 */
export function planOf(value: unknown): PlannedStop[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: PlannedStop[] = [];
  for (const raw of value) {
    if (out.length >= PLAN_MAX_STOPS) break;
    if (!isObject(raw) || typeof raw['key'] !== 'string' || raw['key'] === '' || seen.has(raw['key'])) continue;
    if (!finite(raw['latitude']) || !finite(raw['longitude'])) continue;
    seen.add(raw['key']);
    const endDate = optStr(raw['endDate']);
    const transport = transportOf(raw['transport']);
    const note = optStr(raw['note'])?.slice(0, PLAN_NOTE_MAX);
    out.push({
      key: raw['key'], placeName: typeof raw['placeName'] === 'string' ? raw['placeName'] : '',
      latitude: raw['latitude'], longitude: raw['longitude'], startDate: typeof raw['startDate'] === 'string' ? raw['startDate'] : '',
      ...(endDate ? { endDate } : {}), ...(transport ? { transport } : {}), ...(note ? { note } : {}),
    });
  }
  return out;
}

/** Where the trip stands at a planned stop (1.234): reached, passed by, or still to come — by plan order only, never by date. */
export type PlannedStopState = 'visited' | 'skipped' | 'ahead';

/**
 * The state of every planned stop, in plan order: `visited` when a footprint names it; `skipped` when not visited but a
 * later stop is; `ahead` otherwise. Unplanned footprints and keys no longer in the plan count for nothing. The caller
 * passes the footprints guests may see (published, not archived).
 */
export function plannedStopStates(plan: PlannedStop[], footprints: { plannedStopKey?: string }[]): Map<string, PlannedStopState> {
  const linked = new Set(footprints.map((f) => f.plannedStopKey).filter((k): k is string => !!k));
  let furthest = -1;
  plan.forEach((s, i) => { if (linked.has(s.key)) furthest = i; });
  return new Map(plan.map((s, i) => [s.key, linked.has(s.key) ? 'visited' : i < furthest ? 'skipped' : 'ahead']));
}

/** The first stop still ahead — «Geplant als Nächstes». */
export function nextPlannedStop(plan: PlannedStop[], states: Map<string, PlannedStopState>): PlannedStop | undefined {
  return plan.find((s) => states.get(s.key) === 'ahead');
}

/**
 * The plan as map lines, `[lat, lng]`: `behind` is the whole plan (the faint line behind the real route); `ahead` runs
 * from `lastReal` (the latest footprint position) through every stop after the last visited one — all stops when none is.
 */
export function planRouteParts(
  plan: PlannedStop[], states: Map<string, PlannedStopState>, lastReal?: [number, number],
): { behind: [number, number][]; ahead: [number, number][] } {
  const at = (s: PlannedStop): [number, number] => [s.latitude, s.longitude];
  let lastVisited = -1;
  plan.forEach((s, i) => { if (states.get(s.key) === 'visited') lastVisited = i; });
  const rest = plan.slice(lastVisited + 1).map(at);
  return { behind: plan.map(at), ahead: lastReal && lastVisited >= 0 ? [lastReal, ...rest] : rest };
}

/** The choices of «Geplanter Halt» on a footprint: `«<place> · dd.MM.»`, the day left out when the stop has none. */
export function plannedStopChoices(plan: PlannedStop[]): { key: string; label: string }[] {
  return plan.map((s) => ({
    key: s.key,
    label: s.startDate.length === 8 ? `${s.placeName} · ${s.startDate.slice(6, 8)}.${s.startDate.slice(4, 6)}.` : s.placeName,
  }));
}

const dayMonth = (d: string | undefined): string => (d && d.length === 8 ? `${d.slice(6, 8)}.${d.slice(4, 6)}.` : '');

/** The popup line of a planned stop: `dd.MM.–dd.MM. · <transport> · <note>`, each part only when it is there. */
export function planStopDetail(stop: PlannedStop, transportLabels: Partial<Record<TransportMode, string>>): string {
  const from = dayMonth(stop.startDate);
  const to = dayMonth(stop.endDate);
  const dates = from && to && to !== from ? `${from}–${to}` : from;
  return [dates, stop.transport ? (transportLabels[stop.transport] ?? '') : '', stop.note ?? ''].filter((p) => p !== '').join(' · ');
}
