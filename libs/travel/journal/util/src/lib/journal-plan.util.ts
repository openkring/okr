import { PlannedStop, TRANSPORT_MODES, TransportMode } from '@okr/shared-models';

/** The longest note a planned stop keeps (guests read it on the map). */
export const PLAN_NOTE_MAX = 500;
/** The most stops a plan keeps: an expedition has a few dozen; the cap bounds the journal record. */
export const PLAN_MAX_STOPS = 200;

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
