import { SharedPlaceType } from '@okr/shared-constants';

/** One row of the static place index (`/assets/places/places-index.json`); short keys keep the file small. */
export interface PlaceIndexEntry {
  /** okey of the shared place */
  k: string;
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
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ue/g, 'u')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** 0 = exact, 1 = prefix, 2 = word-prefix, -1 = no match (best over the name and the aliases). */
function matchRank(entry: PlaceIndexEntry, term: string): number {
  let best = -1;
  for (const raw of [entry.n, ...entry.a]) {
    const text = normalizePlaceText(raw);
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
  const withoutCanton = normalizePlaceText(term.trim().replace(/\s+[A-Z]{2}$/, ''));

  const rank = (entry: PlaceIndexEntry): number => {
    const r = matchRank(entry, t);
    if (r >= 0 || withoutCanton === t || withoutCanton.length < 2) return r;
    return matchRank(entry, withoutCanton);
  };

  return entries
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((x) => x.rank >= 0)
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
