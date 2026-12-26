import { chipMatches, distanceKm } from '@okr/shared-util-core';
import { SharedPlaceType } from '@okr/shared-constants';

/** One row of the static place index (`/assets/places/places-index.json`); short keys keep the file small. */
export interface PlaceIndexEntry {
  /** okey of the shared place */
  k: string;
  /**
   * the generated canonical okey (e.g. `ch-<bfsNr>`), set only when it differs from `k`: an adopted place keeps its
   * tenant okey (spec 1.229 §7.2), so a lookup by the canonical okey must match `k` or `o`
   */
  o?: string;
  /** name */
  n: string;
  /** aliases (other languages, spellings) */
  a: string[];
  /** path, e.g. «Erlenbach, Meilen, Zürich, Switzerland» */
  p: string;
  /** place type */
  t: SharedPlaceType;
  lat: number;
  lng: number;
}

/** Ranking of the place types in a result list (best first). */
const TYPE_ORDER: SharedPlaceType[] = ['city', 'locality', 'district', 'region', 'country', 'continent'];

/**
 * Normalises a place name or a search term for matching: lower case, diacritics folded (ü→u), «ue»→«u» (so «Zuerich»
 * equals «Zürich»), «(ZH)» removed, punctuation replaced by a space, whitespace collapsed.
 */
export function normalizePlaceText(s: string): string {
  return s
    .replace(/\([^)]*\)/g, ' ')
    .replace(/ß/g, 'ss')
    .replace(/æ/gi, 'ae')
    .replace(/œ/gi, 'oe')
    .replace(/ø/gi, 'o')
    .replace(/ł/gi, 'l')
    .replace(/đ/gi, 'd')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ue/g, 'u')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Normalised name followed by the normalised aliases, computed once per entry. */
const NORMALIZED = new WeakMap<PlaceIndexEntry, string[]>();

function normalizedTexts(entry: PlaceIndexEntry): string[] {
  let texts = NORMALIZED.get(entry);
  if (!texts) {
    texts = [entry.n, ...entry.a].map(normalizePlaceText);
    NORMALIZED.set(entry, texts);
  }
  return texts;
}

/** 0 = exact, 1 = prefix, 2 = word-prefix, -1 = no match (best over the name and the aliases). */
function matchRank(entry: PlaceIndexEntry, term: string): number {
  let best = -1;
  for (const text of normalizedTexts(entry)) {
    let rank = -1;
    if (text === term) rank = 0;
    else if (text.startsWith(term)) rank = 1;
    else if (` ${text}`.includes(` ${term}`)) rank = 2;
    if (rank >= 0 && (best < 0 || rank < best)) best = rank;
  }
  return best;
}

/**
 * Places matching a free-text term: prefix match on the normalised name or an alias, then word-prefix.
 * Ranking: exact > prefix > word-prefix, then type (city, locality, district, region, country, continent),
 * then shorter name, then name and path. A trailing canton code («Küsnacht ZH») is ignored when nothing else matches.
 */
export function matchPlaces(entries: PlaceIndexEntry[], term: string, limit = 20): PlaceIndexEntry[] {
  const t = normalizePlaceText(term);
  if (t.length < 2) return [];
  const stripped = normalizePlaceText(term.trim().replace(/\s+[A-Z]{2}$/, ''));
  const fallback = stripped !== t && stripped.length >= 2 ? stripped : undefined;

  const ranked: { entry: PlaceIndexEntry; rank: number }[] = [];
  for (const entry of entries) {
    let rank = matchRank(entry, t);
    if (rank < 0 && fallback) rank = matchRank(entry, fallback);
    if (rank >= 0) ranked.push({ entry, rank });
  }

  return ranked
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        TYPE_ORDER.indexOf(a.entry.t) - TYPE_ORDER.indexOf(b.entry.t) ||
        a.entry.n.length - b.entry.n.length ||
        a.entry.n.localeCompare(b.entry.n) ||
        a.entry.p.localeCompare(b.entry.p),
    )
    .slice(0, limit)
    .map((x) => x.entry);
}

/** Search hits that are not yet among the already listed locations (matched by okey). */
export function omitKnownPlaces(hits: PlaceIndexEntry[], known: { okey: string }[]): PlaceIndexEntry[] {
  const have = new Set(known.map((l) => l.okey));
  return hits.filter((h) => !have.has(h.k));
}

/** Hits of the requested type, by the same rule as the tenant chips: no filter or «all» keeps everything. */
export function placesForType(hits: PlaceIndexEntry[], type: string | undefined): PlaceIndexEntry[] {
  return hits.filter((h) => chipMatches(h.t, type));
}

export interface PlaceOption { okey: string; name: string }

/** Options of a place picker: the tenant's own first, then chosen shared places, then search hits; first okey wins. */
export function mergeEnergyOptions(tenant: PlaceOption[], chosen: PlaceOption[], hits: PlaceOption[]): PlaceOption[] {
  const seen = new Set<string>();
  return [...tenant, ...chosen, ...hits].filter((o) => !seen.has(o.okey) && !!seen.add(o.okey));
}

/** Keys that no index entry covers (index not loaded, or a key outside it): these need a read by key. */
export function missingIndexKeys(keys: string[], entries: PlaceIndexEntry[]): string[] {
  const have = new Set(entries.map((e) => e.k));
  return [...new Set(keys.filter((k) => !have.has(k)))];
}

/** True when the entry is the place `key` names: its okey `k` or its canonical okey `o` (an adopted place). */
export function placeHasKey(entry: PlaceIndexEntry, key: string): boolean {
  return entry.k === key || entry.o === key;
}

/** Entries by okey and by canonical okey (`o`); an okey wins over another entry's canonical okey. */
export function placeKeyMap(entries: PlaceIndexEntry[]): Map<string, PlaceIndexEntry> {
  const map = new Map<string, PlaceIndexEntry>();
  for (const e of entries) if (e.o && !map.has(e.o)) map.set(e.o, e);
  for (const e of entries) map.set(e.k, e);
  return map;
}

/** The town (city or locality) nearest to a coordinate, or undefined when none is within `maxKm`. */
export function nearestTown(entries: PlaceIndexEntry[], latitude: number, longitude: number, maxKm: number): PlaceIndexEntry | undefined {
  // one degree of latitude is about 111 km: skips nearly all entries before the trigonometry
  const maxDegrees = maxKm / 110;
  let best: PlaceIndexEntry | undefined;
  let bestKm = maxKm;
  for (const entry of entries) {
    if ((entry.t !== 'city' && entry.t !== 'locality') || Math.abs(entry.lat - latitude) > maxDegrees) continue;
    const km = distanceKm({ lat: latitude, lng: longitude }, { lat: entry.lat, lng: entry.lng });
    if (km <= bestKm) { best = entry; bestKm = km; }
  }
  return best;
}
