import { PlaceHit, PlaceIndexEntry, normalizePlaceText, placeHasKey } from '@okr/location-util';

/** What a place-search hit stands for in the shared hierarchy (spec 1.229 §9). */
export interface SharedPlaceChoice {
  /** okey of the shared place the hit IS — link it instead of creating a duplicate */
  link?: string;
  /** okey of the shared city the new place sits in */
  parentKey?: string;
}

/**
 * Canton code → the names a path may carry for it (the path's region segment is the local official name:
 * «Zürich», «Genève», «Ticino» ...). Names are compared normalised, so spelling variants are listed once.
 */
const CANTON_NAMES: Record<string, string[]> = {
  AG: ['Aargau'], AI: ['Appenzell Innerrhoden'], AR: ['Appenzell Ausserrhoden'], BE: ['Bern', 'Berne'],
  BL: ['Basel-Landschaft'], BS: ['Basel-Stadt'], FR: ['Freiburg', 'Fribourg'], GE: ['Genève', 'Genf', 'Geneva'],
  GL: ['Glarus'], GR: ['Graubünden', 'Grisons', 'Grigioni'], JU: ['Jura'], LU: ['Luzern', 'Lucerne'],
  NE: ['Neuchâtel', 'Neuenburg'], NW: ['Nidwalden'], OW: ['Obwalden'], SG: ['St. Gallen', 'Sankt Gallen'],
  SH: ['Schaffhausen'], SO: ['Solothurn'], SZ: ['Schwyz'], TG: ['Thurgau'], TI: ['Ticino', 'Tessin'],
  UR: ['Uri'], VD: ['Vaud', 'Waadt'], VS: ['Valais', 'Wallis'], ZG: ['Zug'], ZH: ['Zürich', 'Zurich'],
};

const SEGMENT = /\s*,\s*/;

function segmentsOf(entry: PlaceIndexEntry): string[] {
  return entry.p.split(SEGMENT).map(normalizePlaceText);
}

/** The hit's name without the canton suffix the search appends («Elm GL» → «Elm»). */
function bareName(hit: PlaceHit): string {
  const suffix = hit.canton ? ` ${hit.canton}` : '';
  return normalizePlaceText(suffix && hit.name.endsWith(suffix) ? hit.name.slice(0, -suffix.length) : hit.name);
}

function inCanton(entry: PlaceIndexEntry, canton: string): boolean {
  const names = (CANTON_NAMES[canton.toUpperCase()] ?? []).map(normalizePlaceText);
  return segmentsOf(entry).some(s => names.includes(s));
}

/**
 * Maps a swisstopo place hit onto the shared places: a gg25 municipality with a BFS number is the shared
 * `ch-<bfsNr>` (or the adopted place whose canonical okey `o` it is); a gazetteer locality is the shared locality of that name under the hit's municipality; any other hit
 * only gets the shared city it lies in as `parentKey`. Without the matching entry (the index is still empty, or the
 * place is not in it) nothing is claimed, so the diary creates the place as before.
 */
export function sharedPlaceForHit(hit: PlaceHit, entries: PlaceIndexEntry[]): SharedPlaceChoice {
  if (hit.kind === 'municipality' && hit.bfsNr) {
    // an adopted municipality keeps its tenant okey: `ch-<bfsNr>` is then its canonical okey `o`
    const key = `ch-${hit.bfsNr}`;
    const entry = entries.find(e => placeHasKey(e, key));
    return entry ? { link: entry.k } : {};
  }
  const municipality = normalizePlaceText(hit.municipality);
  if (!municipality) return {};
  if (hit.kind === 'locality') {
    const name = bareName(hit);
    const localities = entries.filter(e => e.t === 'locality' && normalizePlaceText(e.n) === name && segmentsOf(e)[1] === municipality
      && (!hit.canton || inCanton(e, hit.canton)));
    // without a canton two same-named localities cannot be told apart
    const locality = localities.length === 1 ? localities[0] : undefined;
    if (locality) return { link: locality.k };
  }
  let cities = entries.filter(e => e.t === 'city' && normalizePlaceText(e.n) === municipality);
  if (hit.canton) cities = cities.filter(e => inCanton(e, hit.canton));
  // without a canton two same-named cities (the two Erlenbachs) cannot be told apart
  return cities.length === 1 ? { parentKey: cities[0].k } : {};
}
