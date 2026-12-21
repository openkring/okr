/**
 * Antarctic icebergs as an overlay on the journal map (spec 2.122). Since 2026-12-21 the source is the tenant's
 * iceberg resources (`resources`, type `iceberg`), imported from the U.S. National Ice Center (USNIC) by
 * `scripts/import-icebergs.ts`: size in km, the USNIC area, a picture and the weekly track since 2014.
 * `getIcebergs` (signed in) and the `icebergs` action of `journalGuest` (guest link) return them; the device keeps
 * the last answer for offline use.
 */
export const USNIC_ICEBERGS_URL = 'https://usicecenter.gov/Products/AntarcIcebergs';
/** Shown on the map while the layer is on, also for a snapshot read from the device offline. */
export const USNIC_ICEBERGS_ATTRIBUTION = { provider: 'U.S. National Ice Center', url: USNIC_ICEBERGS_URL };
/** `ResourceModel.type` of an iceberg; its length and width are in km. */
export const ICEBERG_RESOURCE_TYPE = 'iceberg';
/** Key of the USNIC area (km², a number) in `ResourceModel.data`. */
export const ICEBERG_AREA_KEY = 'areaKm2';

/** One observed position: the day (StoreDate) and decimal degrees. */
export interface IcebergPosition { at: string; lat: number; lng: number }

/**
 * One iceberg: the resource key, the NIC name (e.g. `A76C`), its current position (`lat`/`lng`, observed on `seenAt`),
 * the first observation in the track (`firstSeenAt`), size in km and km² (0 = unknown), the picture's Storage path
 * ('' = none) and the track, ascending.
 */
export interface Iceberg {
  key: string;
  name: string;
  lat: number;
  lng: number;
  seenAt: string;
  firstSeenAt: string;
  lengthKm: number;
  widthKm: number;
  areaKm2: number;
  imageUrl: string;
  positions: IcebergPosition[];
}

/** The icebergs and the newest observation among them (StoreDate, '' if none). */
export interface IcebergSnapshot { revisedAt: string; icebergs: Iceberg[] }

/** Response of `getIcebergs` and of the guest action `icebergs`. */
export interface IcebergsRes extends IcebergSnapshot {
  attribution: { provider: string; url: string };
}

const STORE_DATE = /^\d{8}$/;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function positionsOf(raw: unknown): IcebergPosition[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is IcebergPosition => typeof p?.at === 'string' && STORE_DATE.test(p.at)
      && typeof p.lat === 'number' && Number.isFinite(p.lat) && typeof p.lng === 'number' && Number.isFinite(p.lng))
    .map((p) => ({ at: p.at, lat: p.lat, lng: p.lng }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The area from `ResourceModel.data` (`{ key: 'areaKm2', value: 1151.5 }`), 0 when absent. */
export function icebergAreaOf(data: unknown): number {
  const entry = Array.isArray(data) ? data.find((p) => p?.key === ICEBERG_AREA_KEY) : undefined;
  return num(Number(entry?.value));
}

/** An iceberg from a resource document; undefined when it is not a live iceberg or has no position. */
export function icebergOfResource(key: string, doc: Record<string, unknown>): Iceberg | undefined {
  if (doc['type'] !== ICEBERG_RESOURCE_TYPE || doc['isArchived'] === true) return undefined;
  const positions = positionsOf(doc['positions']);
  const last = positions[positions.length - 1];
  if (!last) return undefined;
  return {
    key,
    name: typeof doc['name'] === 'string' ? doc['name'] : key,
    lat: last.lat,
    lng: last.lng,
    seenAt: last.at,
    firstSeenAt: positions[0].at,
    lengthKm: num(doc['length']),
    widthKm: num(doc['width']),
    areaKm2: icebergAreaOf(doc['data']),
    imageUrl: typeof doc['imageUrl'] === 'string' ? doc['imageUrl'] : '',
    positions,
  };
}

/** The snapshot of a set of resource documents, by name. */
export function icebergSnapshotOf(docs: { key: string; data: Record<string, unknown> }[]): IcebergSnapshot {
  const icebergs = docs.map((d) => icebergOfResource(d.key, d.data)).filter((i): i is Iceberg => !!i)
    .sort((a, b) => a.name.localeCompare(b.name));
  const revisedAt = icebergs.reduce((max, i) => (i.seenAt > max ? i.seenAt : max), '');
  return { revisedAt, icebergs };
}

/** A snapshot read back from device storage, or undefined when it is missing or damaged. */
export function parseStoredIcebergs(raw: string | null | undefined): IcebergSnapshot | undefined {
  try {
    const value = raw ? (JSON.parse(raw) as Partial<IcebergSnapshot>) : undefined;
    if (!value || !Array.isArray(value.icebergs)) return undefined;
    const icebergs = value.icebergs.filter((i): i is Iceberg =>
      typeof i?.key === 'string' && typeof i.name === 'string' && typeof i.lat === 'number' && typeof i.lng === 'number'
      && typeof i.seenAt === 'string' && Array.isArray(i.positions))
      .map((i) => ({ ...i, positions: positionsOf(i.positions) }));
    return { revisedAt: typeof value.revisedAt === 'string' ? value.revisedAt : '', icebergs };
  } catch {
    return undefined;
  }
}

/** `-66.63, 81.92` → `66.63° S, 81.92° E` (two decimals, as USNIC reports them). */
export function formatLatLng(lat: number, lng: number): string {
  return `${Math.abs(lat).toFixed(2)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lng).toFixed(2)}° ${lng < 0 ? 'W' : 'E'}`;
}

/**
 * The track with continuous longitudes: a step across the date line (179° → -179°) becomes 179° → 181°, so the map
 * draws the short way instead of a line around the world. Leaflet takes longitudes beyond ±180.
 */
export function unwrapTrack(positions: IcebergPosition[]): IcebergPosition[] {
  let shift = 0;
  return positions.map((p, i) => {
    if (i > 0) {
      const prev = positions[i - 1].lng;
      if (p.lng - prev > 180) shift -= 360;
      else if (prev - p.lng > 180) shift += 360;
    }
    return { ...p, lng: p.lng + shift };
  });
}

/**
 * The month labels of an iceberg track (`MM/YYYY`, e.g. `04/2025`) keyed by the index of the month's first report.
 * Every month is labelled; a track longer than `maxLabels` months labels every n-th month so the labels stay readable.
 * Expects the positions sorted by date (as `icebergOfResource` returns them).
 */
export function trackMonthLabels(positions: IcebergPosition[], maxLabels = 36): Map<number, string> {
  const firsts: [number, string][] = [];
  let last = '';
  positions.forEach((p, i) => {
    const month = p.at.slice(0, 6);
    if (month.length === 6 && month !== last) {
      last = month;
      firsts.push([i, `${month.slice(4, 6)}/${month.slice(0, 4)}`]);
    }
  });
  const step = Math.max(1, Math.ceil(firsts.length / Math.max(1, maxLabels)));
  return new Map(firsts.filter((_, n) => n % step === 0 || n === firsts.length - 1));
}
