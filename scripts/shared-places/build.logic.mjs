// Builds the shared place hierarchy (spec 2026-12-14-system-city-locations §4–§6) from already parsed source rows.
// Pure functions: no I/O, no network, no Firestore. parse.logic.mjs produces the rows, sources.mjs downloads them.

/**
 * @typedef {{ okey: string, type: 'continent'|'country'|'region'|'district'|'city'|'locality', parentKey: string,
 *   name: string, address: string, latitude?: number, longitude?: number, seaLevel?: number, aliases: string[],
 *   properties: { key: string, value: string }[], index?: string }} SharedRow
 *
 * @typedef {object} Sources  the parsed rows of every source; every field may be missing (treated as empty)
 * @property {{ bfsNr: number, name: string, officialName: string, canton: string, districtNr: number|null, districtName: string }[]} [bfsMunicipalities]  parseBfsMunicipalities
 * @property {{ oldBfsNr: number, oldName: string, newBfsNr: number, date: string }[]} [bfsMutations]  parseBfsMutations
 * @property {{ oldBfsNr: number, oldName: string, newBfsNr: number, date: string }[]} [bfsRenumberings]  parseBfsRenumberings
 * @property {{ name: string, plz: string, bfsNr: number, areaShare: number, lat: number, lng: number }[]} [ortschaften]  parseOrtschaften
 * @property {{ geonameid: number, name: string, asciiName: string, countryCode: string, admin1: string, featureCode: string,
 *   population: number, lat: number, lng: number, elevation: number|null, alternates?: string[] }[]} [geonamesCities]  parseGeonamesCities
 * @property {Map<number, Map<string, string>>} [alternateNames]  parseAlternateNames
 * @property {Map<string, { key: string, countryCode: string, code: string, name: string, geonameid: number }>} [admin1]  parseAdmin1 ('DE.02')
 * @property {Map<string, { iso: string, name: string, capital: string, continent: string, geonameid: number }>} [countryInfo]  parseCountryInfo
 * @property {{ ags: string, name: string, officialName: string, kreis: string, kreisName: string, land: string, landName: string }[]} [destatis]  parseDestatis
 * @property {{ gkz: string, name: string, bezirk: string, bezirkName: string, land: string, landName: string }[]} [statistikAustria]  parseStatistikAustria
 */

/**
 * Canton names, copied from `CANTON_NAMES` in libs/content/diary/util/src/lib/diary-shared-place.util.ts (the diary
 * links its places by them; build.test.mjs reads that file and compares). The FIRST entry is the local official name
 * (spec §6.2) and becomes the region's `name`; the other variants become its aliases.
 */
export const CANTON_NAMES = {
  AG: ['Aargau'], AI: ['Appenzell Innerrhoden'], AR: ['Appenzell Ausserrhoden'], BE: ['Bern', 'Berne'],
  BL: ['Basel-Landschaft'], BS: ['Basel-Stadt'], FR: ['Freiburg', 'Fribourg'], GE: ['Genève', 'Genf', 'Geneva'],
  GL: ['Glarus'], GR: ['Graubünden', 'Grisons', 'Grigioni'], JU: ['Jura'], LU: ['Luzern', 'Lucerne'],
  NE: ['Neuchâtel', 'Neuenburg'], NW: ['Nidwalden'], OW: ['Obwalden'], SG: ['St. Gallen', 'Sankt Gallen'],
  SH: ['Schaffhausen'], SO: ['Solothurn'], SZ: ['Schwyz'], TG: ['Thurgau'], TI: ['Ticino', 'Tessin'],
  UR: ['Uri'], VD: ['Vaud', 'Waadt'], VS: ['Valais', 'Wallis'], ZG: ['Zug'], ZH: ['Zürich', 'Zurich'],
};

/**
 * Destatis' own 2-digit Land key -> GeoNames admin1 code of DE (Bayern is 09 at Destatis, DE.02 at GeoNames) and the
 * ISO 3166-2 code. Austria's `land` already equals GeoNames' AT admin1.
 */
export const DESTATIS_TO_ADMIN1 = {
  '01': { admin1: '10', iso: 'SH' }, '02': { admin1: '04', iso: 'HH' }, '03': { admin1: '06', iso: 'NI' },
  '04': { admin1: '03', iso: 'HB' }, '05': { admin1: '07', iso: 'NW' }, '06': { admin1: '05', iso: 'HE' },
  '07': { admin1: '08', iso: 'RP' }, '08': { admin1: '01', iso: 'BW' }, '09': { admin1: '02', iso: 'BY' },
  '10': { admin1: '09', iso: 'SL' }, '11': { admin1: '16', iso: 'BE' }, '12': { admin1: '11', iso: 'BB' },
  '13': { admin1: '12', iso: 'MV' }, '14': { admin1: '13', iso: 'SN' }, '15': { admin1: '14', iso: 'ST' },
  '16': { admin1: '15', iso: 'TH' },
};

/**
 * The 11 Liechtenstein municipalities: number (BFS code, Wikidata P771), name, point. Verified 2026-12-14 against
 * Wikidata (read-only): https://query.wikidata.org/sparql with
 * `SELECT ?c ?l ?n ?co WHERE { ?c wdt:P771 ?n . ?c wdt:P17 wd:Q347 . OPTIONAL{?c wdt:P625 ?co} ?c rdfs:label ?l FILTER(lang(?l)="de") }`
 * (entities Q1844 Vaduz, Q49654 Triesen, ... ; P625 coordinates).
 */
export const LI_MUNICIPALITIES = [
  { nr: 7001, name: 'Vaduz', lat: 47.140556, lng: 9.522222 },
  { nr: 7002, name: 'Triesen', lat: 47.1, lng: 9.516667 },
  { nr: 7003, name: 'Balzers', lat: 47.066667, lng: 9.5 },
  { nr: 7004, name: 'Triesenberg', lat: 47.116667, lng: 9.533333 },
  { nr: 7005, name: 'Schaan', lat: 47.166667, lng: 9.516667 },
  { nr: 7006, name: 'Planken', lat: 47.183333, lng: 9.533333 },
  { nr: 7007, name: 'Eschen', lat: 47.2, lng: 9.516667 },
  { nr: 7008, name: 'Mauren', lat: 47.219722, lng: 9.542778 },
  { nr: 7009, name: 'Gamprin', lat: 47.21986, lng: 9.50995 },
  { nr: 7010, name: 'Ruggell', lat: 47.24502, lng: 9.53323 },
  { nr: 7011, name: 'Schellenberg', lat: 47.22833, lng: 9.53951 },
];

const CONTINENTS = {
  AF: { name: 'Africa', lat: 1.0, lng: 17.0 }, AS: { name: 'Asia', lat: 34.0, lng: 100.0 },
  EU: { name: 'Europe', lat: 54.0, lng: 15.0 }, NA: { name: 'North America', lat: 45.0, lng: -100.0 },
  OC: { name: 'Oceania', lat: -22.0, lng: 140.0 }, SA: { name: 'South America', lat: -15.0, lng: -60.0 },
};

// Countries that exist even without an imported world city (spec §5.3), with a fallback when countryInfo is absent.
const ALWAYS = {
  CH: { name: 'Switzerland', capital: 'Bern', continent: 'EU' }, LI: { name: 'Liechtenstein', capital: 'Vaduz', continent: 'EU' },
  DE: { name: 'Germany', capital: 'Berlin', continent: 'EU' }, AT: { name: 'Austria', capital: 'Vienna', continent: 'EU' },
};
const LOCAL_NAME_COUNTRIES = new Set(['CH', 'LI', 'DE', 'AT']);

// ---- small pure helpers -------------------------------------------------------------------------------------------

/** Population threshold for a GeoNames city: 100,000 everywhere, 10,000 in DE and AT (spec §5.2). */
export const keepCity = (countryCode, population) => population >= (countryCode === 'DE' || countryCode === 'AT' ? 10000 : 100000);

/** lower-case ASCII, words separated by `-` (Môtiers -> motiers). */
export function localitySlug(name) {
  return name
    .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/Æ/g, 'AE').replace(/œ/g, 'oe').replace(/Œ/g, 'OE').replace(/[øØ]/g, 'o')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Folds a name for comparison only: no case, no diacritics, no punctuation. */
export const fold = (s) => localitySlug(s).replace(/-/g, '');

/**
 * Local name for CH/LI/DE/AT below country level, else English (spec §6.2).
 * @param {{ type: string, localName?: string, englishName?: string }} row
 */
export function placeName(row, countryCode) {
  const local = LOCAL_NAME_COUNTRIES.has(countryCode) && row.type !== 'country' && row.type !== 'continent';
  return (local ? row.localName ?? row.englishName : row.englishName ?? row.localName) ?? '';
}

const CANTON_CODE = new RegExp(`\\s+(${Object.keys(CANTON_NAMES).join('|')})$`);
/** Ortschaft names carry post-office decor: «Küsnacht ZH», «Lausanne 25», «Schwanden (GL)». */
export function normalizeLocalityName(name) {
  let n = name.trim().replace(/\s*\([A-Z]{2}\)$/, '');
  for (let i = 0; i < 2; i++) n = n.replace(/\s+\d+$/, '').replace(CANTON_CODE, '');
  return n.trim();
}

const prop = (key, value) => (value === undefined || value === null || value === '' ? null : { key, value: String(value) });
const props = (...list) => list.filter(Boolean);
const uniq = (list, not = []) => {
  const seen = new Set(not.map((n) => n.toLowerCase()));
  const out = [];
  for (const a of list) {
    const f = a ? a.toLowerCase() : '';
    if (!f || seen.has(f)) continue;
    seen.add(f);
    out.push(a);
  }
  return out;
};
const mean = (rows) => {
  const pts = rows.filter((r) => r.latitude !== undefined && r.longitude !== undefined).sort((a, b) => a.latitude - b.latitude || a.longitude - b.longitude); // sorted: the sum must not depend on input order
  if (!pts.length) return {};
  const r6 = (n) => Math.round(n * 1e6) / 1e6;
  return { latitude: r6(pts.reduce((s, r) => s + r.latitude, 0) / pts.length), longitude: r6(pts.reduce((s, r) => s + r.longitude, 0) / pts.length) };
};
const point = (lat, lng) => (typeof lat === 'number' && typeof lng === 'number' ? { latitude: lat, longitude: lng } : {});
const row = (okey, type, parentKey, name, rest = {}) => ({
  okey, type, parentKey, name, address: '', latitude: undefined, longitude: undefined, seaLevel: undefined, aliases: [], properties: [], ...rest,
});
const lc = (s) => s.toLowerCase();

/** Total order on Ortschaften rows, input-order independent: larger share first, then lowest bfsNr, lowest plz, name. */
const byShare = (a, b) => b.areaShare - a.areaShare || a.bfsNr - b.bfsNr || String(a.plz).localeCompare(String(b.plz)) || String(a.name).localeCompare(String(b.name));

/** Latin-script alternate names with a diacritic or non-ASCII letter: the local spellings («København»), not transliterations. */
const LATIN_DIACRITIC = /^(?=.*[^\x00-\x7f])[\p{Script=Latin}\s'.\-’]+$/u;
const localSpelling = (a) => LATIN_DIACRITIC.test(a) && a.split(/\s+/).length <= 2; // «Lungsod ng München» is a translation, not a spelling

// ---- shared preparation (cached per sources object) ----------------------------------------------------------------

const cache = new WeakMap();

function prepare(sources) {
  if (cache.has(sources)) return cache.get(sources);
  const ctx = {
    bfs: sources.bfsMunicipalities ?? [],
    mutations: sources.bfsMutations ?? [],
    renumberings: sources.bfsRenumberings ?? [],
    unresolved: [],
    ortschaften: sources.ortschaften ?? [],
    geo: sources.geonamesCities ?? [],
    alt: sources.alternateNames ?? new Map(),
    admin1: sources.admin1 ?? new Map(),
    countryInfo: sources.countryInfo ?? new Map(),
    destatis: sources.destatis ?? [],
    austria: sources.statistikAustria ?? [],
    unmatched: [],
  };
  ctx.country = (cc) => ctx.countryInfo.get(cc) ?? (ALWAYS[cc] ? { iso: cc, ...ALWAYS[cc] } : undefined);
  ctx.geoByCountry = new Map();
  for (const c of ctx.geo) {
    if (!ctx.geoByCountry.has(c.countryCode)) ctx.geoByCountry.set(c.countryCode, []);
    ctx.geoByCountry.get(c.countryCode).push(c);
  }
  ctx.plan = planCities(ctx);
  cache.set(sources, ctx);
  return ctx;
}

/** Aliases for a GeoNames city: its English name, ASCII name, the five translations, and local diacritic spellings. */
function geoAliases(ctx, g, name) {
  const t = ctx.alt.get(g.geonameid);
  return uniq([g.name, g.asciiName, ...(t ? ['de', 'en', 'fr', 'it', 'es'].map((l) => t.get(l)) : []), ...(g.alternates ?? []).filter(localSpelling)], [name]);
}

/** GeoNames cities of a country keyed by every folded name tier: [name, asciiName, German name], then all alternates. */
function geoIndex(ctx, cc) {
  const tier1 = new Map();
  const tier2 = new Map();
  const add = (m, key, g) => { const f = fold(key); if (f) { if (!m.has(f)) m.set(f, new Set()); m.get(f).add(g); } };
  for (const g of ctx.geoByCountry.get(cc) ?? []) {
    add(tier1, g.name, g); add(tier1, g.asciiName, g); add(tier1, ctx.alt.get(g.geonameid)?.get('de') ?? '', g);
    for (const a of g.alternates ?? []) add(tier2, a, g);
  }
  return { tier1, tier2 };
}
const stripParen = (s) => s.replace(/\s*\(.*?\)\s*/g, ' ').trim();
const firstOfBilingual = (s) => s.split('/')[0].trim(); // «Cottbus/Chóśebuz», «Bautzen / Budyšin»

/** The one GeoNames city of `cc` (optionally limited by `ok`) that carries `name`; undefined when none or ambiguous. */
function uniqueGeo(index, name, ok = () => true) {
  for (const tier of [index.tier1, index.tier2]) {
    for (const key of [name, stripParen(name)]) {
      const hit = [...(tier.get(fold(key)) ?? [])].filter(ok);
      if (hit.length === 1) return hit[0];
      if (hit.length > 1) return undefined;
    }
  }
  return undefined;
}

const geoProps = (g) => [prop('geonameid', g?.geonameid), prop('population', g?.population || undefined)];

/**
 * Plans every city row (CH, LI, DE, AT, world) with the region / district it hangs from, so the upper levels can be
 * limited to what holds a city. Returns [{ row, cc }].
 */
function planCities(ctx) {
  const plan = [];
  const push = (cc, r) => plan.push({ cc, row: r });

  // ---- CH: every municipality of the BFS snapshot
  const bestOrt = new Map();
  for (const o of ctx.ortschaften) if (!bestOrt.has(o.bfsNr) || byShare(o, bestOrt.get(o.bfsNr)) < 0) bestOrt.set(o.bfsNr, o);
  const chIndex = geoIndex(ctx, 'CH');
  for (const m of [...ctx.bfs].sort((a, b) => a.bfsNr - b.bfsNr)) {
    const pseudo = !m.districtNr || /^Kanton /.test(m.districtName);
    const g = uniqueGeo(chIndex, m.name, (c) => c.admin1 === m.canton);
    // TODO(spec §5.1): replace the Ortschaften point by the swissBOUNDARIES3D representative point of the municipality
    // and `seaLevel` by the swisstopo height service; the Ortschaften point (largest address share) lies inside it.
    const o = bestOrt.get(m.bfsNr);
    push('CH', row(`ch-${m.bfsNr}`, 'city', pseudo ? `rg-ch-${lc(m.canton)}` : `ds-ch-${m.districtNr}`, m.name, {
      ...point(o?.lat, o?.lng),
      seaLevel: g?.elevation ?? undefined,
      aliases: uniq([m.officialName, ...(g ? geoAliases(ctx, g, m.name) : [])], [m.name]),
      properties: props(prop('bfsNr', m.bfsNr), prop('canton', m.canton), prop('officialName', m.officialName), ...geoProps(g)),
    }));
  }

  // ---- LI: the 11 municipalities kept in this file
  const liIndex = geoIndex(ctx, 'LI');
  for (const m of LI_MUNICIPALITIES) {
    const g = uniqueGeo(liIndex, m.name);
    push('LI', row(`li-${m.nr}`, 'city', 'cc-li', m.name, {
      latitude: m.lat, longitude: m.lng, seaLevel: g?.elevation ?? undefined,
      aliases: g ? geoAliases(ctx, g, m.name) : [],
      properties: props(prop('liNr', m.nr), ...geoProps(g)),
    }));
  }

  // ---- DE: GeoNames towns >= 10,000, joined to their Destatis municipality by name within the Land
  const kreisSize = new Map();
  for (const d of ctx.destatis) kreisSize.set(d.kreis, (kreisSize.get(d.kreis) ?? 0) + 1);
  const admin1ToLand = new Map(Object.entries(DESTATIS_TO_ADMIN1).map(([land, v]) => [v.admin1, land]));
  const isKreisfrei = (d) => kreisSize.get(d.kreis) === 1 && !/^(Land)?[Kk]reis /.test(d.kreisName);
  joinRegister(ctx, 'DE', plan, {
    entries: ctx.destatis, landOf: (g) => admin1ToLand.get(g.admin1), landOfEntry: (d) => d.land,
    key: (d) => d.ags, okey: (d) => `de-${d.ags}`,
    parent: (d) => (isKreisfrei(d) ? `rg-de-${DESTATIS_TO_ADMIN1[d.land]?.admin1}` : `ds-de-${d.kreis}`),
    ids: (d) => [prop('ags', d.ags)],
    prefer: (d) => isKreisfrei(d) || /,\s*\S*(Stadt|stadt)/.test(d.officialName),
  });

  // ---- AT: GeoNames towns >= 10,000, joined to their Statistik Austria municipality
  const bezirkSize = new Map();
  for (const a of ctx.austria) bezirkSize.set(a.bezirk, (bezirkSize.get(a.bezirk) ?? 0) + 1);
  joinRegister(ctx, 'AT', plan, {
    entries: ctx.austria, landOf: (g) => g.admin1, landOfEntry: (a) => a.land,
    key: (a) => a.gkz, okey: (a) => `at-${a.gkz}`,
    parent: (a) => (bezirkSize.get(a.bezirk) === 1 ? `rg-at-${a.land}` : `ds-at-${a.bezirk}`), // Statutarstadt: no Bezirk row
    ids: (a) => [prop('gkz', a.gkz)],
  });

  // ---- the world
  for (const g of ctx.geo) {
    if (LOCAL_NAME_COUNTRIES.has(g.countryCode) || !keepCity(g.countryCode, g.population)) continue;
    const info = ctx.country(g.countryCode);
    if (!info || info.continent === 'AN' || !CONTINENTS[info.continent]) continue;
    const region = ctx.admin1.has(`${g.countryCode}.${g.admin1}`) ? `rg-${lc(g.countryCode)}-${lc(g.admin1)}` : '';
    push(g.countryCode, row(`gn-${g.geonameid}`, 'city', region || `cc-${lc(g.countryCode)}`, placeName({ type: 'city', englishName: g.name }, g.countryCode), {
      ...point(g.lat, g.lng), seaLevel: g.elevation ?? undefined,
      aliases: geoAliases(ctx, g, g.name),
      properties: props(...geoProps(g)),
    }));
  }
  return plan;
}

/** Joins the qualifying GeoNames towns of DE or AT to their register municipality; unmatched ones become gn- rows. */
function joinRegister(ctx, cc, plan, { entries, landOf, landOfEntry, key, okey, parent, ids, prefer = () => false }) {
  const byLand = new Map();
  for (const e of entries) {
    const land = landOfEntry(e);
    if (!byLand.has(land)) byLand.set(land, new Map());
    for (const k of new Set([fold(e.name), fold(stripParen(e.name)), fold(firstOfBilingual(e.name))])) {
      const m = byLand.get(land);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(e);
    }
  }
  const claimed = new Map(); // register key -> geonameid
  const matches = [];
  for (const g of ctx.geoByCountry.get(cc) ?? []) {
    if (!keepCity(cc, g.population)) continue;
    const land = landOf(g);
    const names = byLand.get(land) ?? new Map();
    const t = ctx.alt.get(g.geonameid);
    let hit;
    for (const n of [g.name, g.asciiName, t?.get('de'), stripParen(g.name), ...(g.alternates ?? [])]) {
      let found = n ? [...new Set(names.get(fold(n)) ?? [])] : [];
      if (found.length > 1 && found.filter(prefer).length === 1) found = found.filter(prefer); // Fürth the city, not the village
      if (found.length === 1) { hit = found[0]; break; }
      if (found.length > 1) break;
    }
    matches.push({ g, hit });
    if (hit) claimed.set(key(hit), (claimed.has(key(hit)) ? -1 : g.geonameid));
  }
  for (const { g, hit } of matches) {
    if (hit && claimed.get(key(hit)) === g.geonameid) {
      plan.push({ cc, row: row(okey(hit), 'city', parent(hit), hit.name, {
        ...point(g.lat, g.lng), seaLevel: g.elevation ?? undefined,
        aliases: uniq([hit.officialName, ...geoAliases(ctx, g, hit.name)], [hit.name]),
        properties: props(...ids(hit), ...geoProps(g), prop('officialName', hit.officialName)),
      }) });
      continue;
    }
    // a GeoNames town without a register municipality is often a borough (Zündorf): no row, listed for review
    ctx.unmatched.push({ countryCode: cc, geonameid: g.geonameid, name: g.name, admin1: g.admin1, population: g.population });
  }
}

// ---- the builders ---------------------------------------------------------------------------------------------------

const countryCodesWithCity = (ctx) => new Set([...ctx.plan.map((p) => p.cc), ...Object.keys(ALWAYS)]);

/** Continents that hold a country (Antarctica never). */
export function buildContinents(sources) {
  const ctx = prepare(sources);
  const codes = new Set();
  for (const cc of countryCodesWithCity(ctx)) { const c = ctx.country(cc)?.continent; if (CONTINENTS[c]) codes.add(c); }
  return [...codes].sort().map((c) => row(`ct-${lc(c)}`, 'continent', '', CONTINENTS[c].name, point(CONTINENTS[c].lat, CONTINENTS[c].lng)));
}

/** Countries that hold an imported city, plus CH, LI, DE, AT. The point is the capital's. */
export function buildCountries(sources) {
  const ctx = prepare(sources);
  const out = [];
  for (const cc of [...countryCodesWithCity(ctx)].sort()) {
    const info = ctx.country(cc);
    if (!info || !CONTINENTS[info.continent]) continue;
    const cities = ctx.geoByCountry.get(cc) ?? [];
    const cap = cities.find((c) => c.featureCode === 'PPLC') ?? cities.find((c) => info.capital && c.name === info.capital);
    const pt = cap ? point(cap.lat, cap.lng) : mean(ctx.plan.filter((p) => p.cc === cc).map((p) => p.row));
    out.push(row(`cc-${lc(cc)}`, 'country', `ct-${lc(info.continent)}`, placeName({ type: 'country', englishName: info.name }, cc), {
      ...pt, properties: props(prop('iso3166_1', cc), prop('geonameid', info.geonameid || undefined)),
    }));
  }
  return out;
}

/** Cantons (all 26), Länder (all 16), Bundesländer (all 9) and every world admin1 that holds a city. */
export function buildRegions(sources) {
  const ctx = prepare(sources);
  const cities = ctx.plan.map((p) => p.row);
  const out = [];
  const make = (okey, cc, name, englishName, extra) => {
    const holds = cities.filter((r) => r.parentKey === okey || (r.parentKey.startsWith('ds-') && districtRegion(ctx).get(r.parentKey) === okey));
    out.push(row(okey, 'region', `cc-${lc(cc)}`, name, { ...mean(holds), aliases: uniq([].concat(englishName ?? []), [name]), ...extra }));
  };
  for (const [code, [name, ...variants]] of Object.entries(CANTON_NAMES)) {
    const a1 = ctx.admin1.get(`CH.${code}`);
    make(`rg-ch-${lc(code)}`, 'CH', name, [...variants, a1?.name], { properties: props(prop('iso3166_2', `CH-${code}`), prop('geonameid', a1?.geonameid)) });
  }
  for (const [land, v] of Object.entries(DESTATIS_TO_ADMIN1)) {
    const a1 = ctx.admin1.get(`DE.${v.admin1}`);
    const landName = ctx.destatis.find((d) => d.land === land)?.landName || a1?.name || land;
    make(`rg-de-${v.admin1}`, 'DE', landName, a1?.name, { properties: props(prop('iso3166_2', `DE-${v.iso}`), prop('geonameid', a1?.geonameid)) });
  }
  for (let n = 1; n <= 9; n++) {
    const land = `0${n}`;
    const a1 = ctx.admin1.get(`AT.${land}`);
    const landName = ctx.austria.find((a) => a.land === land)?.landName || a1?.name || land;
    make(`rg-at-${land}`, 'AT', landName, a1?.name, { properties: props(prop('iso3166_2', `AT-${n}`), prop('geonameid', a1?.geonameid)) });
  }
  const world = new Set(cities.filter((r) => /^rg-(?!ch-|de-|at-)/.test(r.parentKey)).map((r) => r.parentKey));
  for (const okey of [...world].sort()) {
    const [, cc, ...rest] = okey.split('-');
    const a1 = [...ctx.admin1.values()].find((a) => `rg-${lc(a.countryCode)}-${lc(a.code)}` === okey);
    if (!a1) continue;
    make(okey, cc.toUpperCase(), placeName({ type: 'region', englishName: a1.name }, cc.toUpperCase()), undefined, { properties: props(prop('geonameid', a1.geonameid)) });
  }
  return out;
}

/** district okey -> region okey, for the registers of CH, DE and AT. */
const districtRegionCache = new WeakMap();
function districtRegion(ctx) {
  if (!districtRegionCache.has(ctx)) {
    const m = new Map();
    for (const b of ctx.bfs) if (b.districtNr && !/^Kanton /.test(b.districtName)) m.set(`ds-ch-${b.districtNr}`, `rg-ch-${lc(b.canton)}`);
    for (const d of ctx.destatis) m.set(`ds-de-${d.kreis}`, `rg-de-${DESTATIS_TO_ADMIN1[d.land]?.admin1}`);
    for (const a of ctx.austria) m.set(`ds-at-${a.bezirk}`, `rg-at-${a.land}`);
    districtRegionCache.set(ctx, m);
  }
  return districtRegionCache.get(ctx);
}

/** Bezirke / Landkreise / politische Bezirke from the official registers. A kreisfreie Stadt / Statutarstadt is no district. */
export function buildDistricts(sources) {
  const ctx = prepare(sources);
  const children = new Map();
  for (const { row: r } of ctx.plan) if (r.parentKey.startsWith('ds-')) { if (!children.has(r.parentKey)) children.set(r.parentKey, []); children.get(r.parentKey).push(r); }
  const out = [];
  const add = (okey, parentKey, name, properties) => out.push(row(okey, 'district', parentKey, name, { ...mean(children.get(okey) ?? []), properties }));
  const seen = new Set();
  for (const b of [...ctx.bfs].sort((a, c) => (a.districtNr ?? 0) - (c.districtNr ?? 0))) {
    if (!b.districtNr || /^Kanton /.test(b.districtName) || seen.has(b.districtNr)) continue;
    seen.add(b.districtNr);
    add(`ds-ch-${b.districtNr}`, `rg-ch-${lc(b.canton)}`, b.districtName, props(prop('bfsDistrictNr', b.districtNr)));
  }
  const kreisSize = new Map();
  for (const d of ctx.destatis) kreisSize.set(d.kreis, (kreisSize.get(d.kreis) ?? 0) + 1);
  for (const d of ctx.destatis) {
    if (seen.has(`de${d.kreis}`)) continue;
    seen.add(`de${d.kreis}`);
    if (kreisSize.get(d.kreis) === 1 && !/^(Land)?[Kk]reis /.test(d.kreisName)) continue; // kreisfreie Stadt
    add(`ds-de-${d.kreis}`, `rg-de-${DESTATIS_TO_ADMIN1[d.land]?.admin1}`, d.kreisName, props(prop('ags', d.kreis)));
  }
  const bezirkSize = new Map();
  for (const a of ctx.austria) bezirkSize.set(a.bezirk, (bezirkSize.get(a.bezirk) ?? 0) + 1);
  for (const a of ctx.austria) {
    if (seen.has(`at${a.bezirk}`)) continue;
    seen.add(`at${a.bezirk}`);
    if (bezirkSize.get(a.bezirk) === 1) continue; // Statutarstadt
    add(`ds-at-${a.bezirk}`, `rg-at-${a.land}`, `Bezirk ${a.bezirkName}`, props(prop('gkz', a.bezirk)));
  }
  return out;
}

/** The city rows: CH, LI, DE, AT and the world. */
export function buildMunicipalities(sources) {
  return prepare(sources).plan.map((p) => p.row);
}

/** GeoNames towns of DE and AT that found no register municipality (listed by the dry run for review). */
export function unmatchedTowns(sources) {
  return prepare(sources).unmatched;
}

const byMutation = (a, b) => a.date.localeCompare(b.date) || a.oldBfsNr - b.oldBfsNr || a.newBfsNr - b.newBfsNr || a.oldName.localeCompare(b.oldName);

/** The number a chain ends at (for the unresolved report). */
function lastOf(m, byOld) {
  let cur = m.newBfsNr;
  let date = m.date;
  const seen = new Set();
  for (let i = 0; i < 25; i++) {
    const next = (byOld.get(cur) ?? []).find((r) => r !== m && r.date >= date && r.newBfsNr !== cur && !seen.has(r));
    if (!next) break;
    seen.add(next); cur = next.newBfsNr; date = next.date;
  }
  return cur;
}

/** The municipality a former municipality ended up in today, following A -> B -> C. undefined when it no longer exists. */
function finalMunicipality(m, byOld, current) {
  let cur = m.newBfsNr;
  let date = m.date;
  const seen = new Set();
  for (let i = 0; i < 25; i++) {
    const next = (byOld.get(cur) ?? []).find((r) => r !== m && r.date >= date && r.newBfsNr !== cur && !seen.has(r));
    if (!next) break;
    seen.add(next);
    cur = next.newBfsNr;
    date = next.date;
  }
  return current.has(cur) ? cur : undefined;
}

/**
 * CH localities (spec §5.5): former municipalities of the merger history plus the Ortschaften whose name differs from
 * their municipality's. Merged per municipality by name; a locality equal to its municipality is dropped.
 */
export function buildLocalities(sources) {
  const ctx = prepare(sources);
  const munis = new Map(ctx.bfs.map((m) => [m.bfsNr, m]));
  const muniRow = new Map(ctx.plan.filter((p) => p.cc === 'CH').map((p) => [p.row.okey, p.row]));
  const out = new Map(); // okey -> row

  // an Ortschaft (name + PLZ) that spans several municipalities belongs to the one holding most of it
  const best = new Map();
  for (const o of ctx.ortschaften) {
    if (!munis.has(o.bfsNr)) continue;
    const k = `${o.name}|${o.plz}`;
    if (!best.has(k) || byShare(o, best.get(k)) < 0) best.set(k, o);
  }
  const ortByMuniSlug = new Map();
  for (const o of [...best.values()].sort(byShare)) {
    const name = normalizeLocalityName(o.name);
    const k = `${o.bfsNr}|${localitySlug(name)}`;
    if (!ortByMuniSlug.has(k)) ortByMuniSlug.set(k, { ...o, name });
  }

  const byOld = new Map();
  // the chain follows mergers and renumberings; only mergers make localities
  for (const m of [...ctx.mutations, ...ctx.renumberings]) { if (!byOld.has(m.oldBfsNr)) byOld.set(m.oldBfsNr, []); byOld.get(m.oldBfsNr).push(m); }
  for (const list of byOld.values()) list.sort(byMutation);
  ctx.unresolved = [];

  const same = (name, muni) => fold(name) === fold(muni.name);
  const make = (muni, name, o, former) => {
    const slug = localitySlug(name);
    const parent = muniRow.get(`ch-${muni.bfsNr}`);
    return row(`chl-${muni.bfsNr}-${slug}`, 'locality', `ch-${muni.bfsNr}`, name, {
      ...(o ? point(o.lat, o.lng) : { latitude: parent?.latitude, longitude: parent?.longitude }), // TODO(spec §5.1): the polygon point
      properties: props(prop('bfsNr', former?.oldBfsNr), prop('canton', muni.canton), prop('plz', o?.plz)),
    });
  };

  for (const m of [...ctx.mutations].sort(byMutation)) {
    const finalNr = finalMunicipality(m, byOld, munis);
    const muni = munis.get(finalNr);
    if (!muni) {
      ctx.unresolved.push({ oldBfsNr: m.oldBfsNr, oldName: m.oldName, date: m.date, endsAt: lastOf(m, byOld) });
      continue;
    }
    const name = normalizeLocalityName(m.oldName);
    if (!name || same(name, muni)) continue;
    const r = make(muni, name, ortByMuniSlug.get(`${muni.bfsNr}|${localitySlug(name)}`), m);
    if (!out.has(r.okey)) out.set(r.okey, r);
  }
  for (const o of ortByMuniSlug.values()) {
    const muni = munis.get(o.bfsNr);
    if (same(o.name, muni)) continue;
    const r = make(muni, o.name, o);
    if (!out.has(r.okey)) out.set(r.okey, r);
  }
  const { rows, folded } = foldLocalityVariants([...out.values()]);
  ctx.folded = folded;
  return rows.sort((a, b) => a.okey.localeCompare(b.okey));
}

/** «X b. Y» and «X bei Y» spell the same place: compared as «x bei y». */
const variantKey = (name) => fold(name.replace(/\s+b\.\s*/g, ' bei '));
/** «X» of «X b. Y» / «X bei Y»; undefined for a name without that qualifier. */
const bareOfQualified = (name) => name.match(/^(.+?)\s+(?:b\.|bei)\s+\S.*$/)?.[1];

/**
 * Folds same-parent locality duplicates BEFORE the okeys are final (1.229 final review I6): «X b. Y» with «X bei Y», and
 * «X» with its only «X b. Y» / «X bei Y» under the same municipality. The first row of a pair stays (former municipalities
 * come before Ortschaften, each in a fixed order); the other's name and aliases become aliases of the kept row (index text
 * only, no stored doc). A kept row without its own Ortschaft takes the folded row's point and PLZ.
 * @param {SharedRow[]} list  locality rows in build order
 * @returns {{ rows: SharedRow[], folded: { kept: string, folded: string }[] }}
 */
export function foldLocalityVariants(list) {
  const folded = [];
  const absorb = (kept, other) => {
    const aliases = uniq([...kept.aliases, other.name, ...other.aliases], [kept.name]);
    const hasPlz = kept.properties.some((p) => p.key === 'plz');
    const otherPlz = other.properties.find((p) => p.key === 'plz');
    const borrow = !hasPlz && otherPlz;
    folded.push({ kept: kept.okey, folded: other.okey });
    return {
      ...kept, aliases,
      ...(borrow ? { latitude: other.latitude, longitude: other.longitude, properties: [...kept.properties, otherPlz] } : {}),
    };
  };
  // 1. «X b. Y» = «X bei Y»
  const byVariant = new Map();
  for (const r of list) {
    const k = `${r.parentKey}|${variantKey(r.name)}`;
    byVariant.set(k, byVariant.has(k) ? absorb(byVariant.get(k), r) : r);
  }
  // 2. «X» = its single «X b./bei Y» under the same municipality
  const rows = new Map([...byVariant.values()].map((r) => [r.okey, r])); // okey -> row, build order kept
  const bareByName = new Map();
  for (const r of rows.values()) if (!bareOfQualified(r.name)) bareByName.set(`${r.parentKey}|${fold(r.name)}`, r.okey);
  const qualifiedPerBare = new Map();
  for (const r of rows.values()) {
    const bare = bareOfQualified(r.name);
    if (!bare) continue;
    const k = `${r.parentKey}|${fold(bare)}`;
    if (!qualifiedPerBare.has(k)) qualifiedPerBare.set(k, []);
    qualifiedPerBare.get(k).push(r.okey);
  }
  for (const [k, qualified] of qualifiedPerBare) {
    const bareOkey = bareByName.get(k);
    if (!bareOkey || qualified.length !== 1) continue; // two «X bei …» under one municipality stay apart
    rows.set(bareOkey, absorb(rows.get(bareOkey), rows.get(qualified[0])));
    rows.delete(qualified[0]);
  }
  return { rows: [...rows.values()], folded };
}

/** The locality pairs `buildLocalities` folds (I6), for the dry-run report. */
export function foldedLocalities(sources) {
  const ctx = prepare(sources);
  buildLocalities(sources);
  return ctx.folded ?? [];
}

/** Former municipalities whose chain does not end at a current municipality (never skipped silently; expected: none). */
export function unresolvedLocalities(sources) {
  const ctx = prepare(sources);
  buildLocalities(sources);
  return ctx.unresolved;
}

/** GeoNames cities of the rest of the world (the `gn-` rows; DE and AT towns are joined in buildMunicipalities). */
export function buildWorldCities(sources) {
  return prepare(sources).plan.filter((p) => p.row.okey.startsWith('gn-')).map((p) => p.row);
}

/** `address`: the path upward without the row itself and the continent («Glarus Süd, Glarus, Switzerland»). */
export function withAddressPath(rows) {
  const byKey = new Map(rows.map((r) => [r.okey, r]));
  return rows.map((r) => {
    const names = [];
    let cur = byKey.get(r.parentKey);
    for (let i = 0; cur && i < 10; i++) {
      names.push(cur);
      cur = byKey.get(cur.parentKey);
    }
    const path = names.filter((p) => p.type !== 'continent').map((p) => p.name);
    const continent = names.find((p) => p.type === 'continent');
    return { ...r, address: (path.length ? path : continent ? [continent.name] : []).join(', ') };
  });
}

/** `index`: the search text, `n:<name> a:<aliases>`. */
export function withIndexText(r) {
  return { ...r, index: `n:${r.name} a:${r.aliases.join(' ')}` };
}

/**
 * The whole hierarchy: continents, countries, regions, districts, cities, localities, each with address path and
 * search text. `sources` is an object of already parsed rows (see the Sources typedef above).
 * @param {Sources} sources
 * @returns {SharedRow[]}
 */
export function buildSharedRows(sources) {
  const rows = [
    ...buildContinents(sources),
    ...buildCountries(sources),
    ...buildRegions(sources),
    ...buildDistricts(sources),
    ...buildMunicipalities(sources),
    ...buildLocalities(sources),
  ];
  return withAddressPath(rows).map(withIndexText);
}
