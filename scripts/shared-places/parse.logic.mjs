// Pure parsers for the source files of the shared-places import (spec 2026-12-14-system-city-locations §5).
// Each takes the file's text and returns plain rows; no I/O (sources.mjs downloads, fixtures/ holds real excerpts).

const lines = (text) => text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l !== '');

/** Split one delimited line; honours double quotes ("a,b", "" as an escaped quote). */
export function splitLine(line, sep) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/** Header-keyed rows of a delimited file. */
const table = (text, sep) => {
  const [head, ...rest] = lines(text);
  const keys = splitLine(head, sep);
  return rest.map((l) => {
    const c = splitLine(l, sep);
    return Object.fromEntries(keys.map((k, i) => [k, c[i] ?? '']));
  });
};

const num = (s) => (s === '' || s === undefined ? null : Number(s));
/** dd.mm.yyyy -> yyyy-mm-dd */
const isoFromDotted = (s) => { const [d, m, y] = s.split('.'); return `${y}-${m}-${d}`; };

/**
 * BFS snapshot (agvchapp, all levels): the municipalities (Level 3) with canton (Level 1 ShortName) and district
 * (Level 2: BfsCode, Name). `name` drops the canton suffix «(ZH)»; `officialName` keeps it.
 */
export function parseBfsMunicipalities(csv) {
  const rows = table(csv, ',');
  // HistoricalCode is only unique within a level (10078 is a district and a historic municipality): look the parent up on its level
  const byCode = new Map(rows.map((r) => [`${r.Level}|${r.HistoricalCode}`, r]));
  return rows
    .filter((r) => r.Level === '3')
    .map((r) => {
      const district = byCode.get(`2|${r.Parent}`);
      const canton = district && byCode.get(`1|${district.Parent}`);
      return {
        bfsNr: Number(r.BfsCode),
        name: r.Name.replace(/\s*\([A-Z]{2}\)$/, ''),
        officialName: r.Name,
        canton: canton?.ShortName ?? '',
        districtNr: district ? Number(district.BfsCode) : null,
        districtName: district?.Name ?? '',
      };
    });
}

// Step 23 is normally a rename (Wilen bei Wil 4752 -> Wilen (TG) 4786 stays out), but BFS registers this 1964
// absorption with step 23: Henau (3404) into Uzwil (3408).
const ABSORBED_AS_RENAME = new Set([3404]);

/**
 * BFS mutations: municipalities absorbed into another since 1960-01-01. Initial step 29 marks a municipality that
 * ceases; renumberings (26 -> 26), renames, district and territory changes have no step 29 and stay out.
 * Rows may carry oldBfsNr === newBfsNr (the old number lives on in the merged municipality, e.g. Lüterkofen 2455 ->
 * Lüterkofen-Ichertswil 2455): consumers must not key a locality by oldBfsNr alone. Chains are returned as-is.
 */
export function parseBfsMutations(csv) {
  return table(csv, ',')
    .filter((r) => r.InitialStep === '29' || ABSORBED_AS_RENAME.has(Number(r.InitialCode)))
    .map((r) => ({ oldBfsNr: Number(r.InitialCode), oldName: r.InitialName, newBfsNr: Number(r.TerminalCode), date: isoFromDotted(r.MutationDate) }))
    .filter((r) => r.date >= '1960-01-01');
}

/**
 * BFS renumberings: a municipality that keeps its name but gets a new number (initial step 26 or 27, codes differ,
 * same name on both sides: Neckertal 3378 -> 3396, Biel-Benken 2805 -> 2764). Swaps between two municipalities
 * (Fläsch / Maienfeld) and splits have different names and stay out. The chain of an absorbed municipality
 * (A -> B, later B -> B') needs them to reach today's number.
 */
export function parseBfsRenumberings(csv) {
  return table(csv, ',')
    .filter((r) => (r.InitialStep === '26' || r.InitialStep === '27') && r.InitialCode !== r.TerminalCode && r.InitialName === r.TerminalName)
    .map((r) => ({ oldBfsNr: Number(r.InitialCode), oldName: r.InitialName, newBfsNr: Number(r.TerminalCode), date: isoFromDotted(r.MutationDate) }))
    .filter((r) => r.date >= '1960-01-01');
}

/**
 * swisstopo «PLZ und Ortschaften» (WGS84 CSV, ';'). One row per Ortschaft x municipality. `areaShare` is the file's
 * Adressenanteil (share of the addresses of the PLZ6 area that lie in the municipality) as a fraction 0..1.
 */
export function parseOrtschaften(csv) {
  return table(csv, ';').map((r) => ({
    name: r.Ortschaftsname,
    plz: r.PLZ4,
    bfsNr: Number(r['BFS-Nr']),
    lat: Number(r.N),
    lng: Number(r.E),
    areaShare: Math.round(Number(r.Adressenanteil.replace('%', '').trim()) * 1e6) / 1e8, // 28.996 % -> 0.28996, no float noise
  }));
}

const CITY_CODES = /^(PPL|PPLA\d?|PPLC)$/;
/** GeoNames cities5000.txt: PPL, PPLA, PPLA2..4 and PPLC only (PPLX city districts etc. dropped). */
export function parseGeonamesCities(tsv) {
  return lines(tsv)
    .map((l) => l.split('\t'))
    .filter((c) => CITY_CODES.test(c[7]))
    .map((c) => ({
      geonameid: Number(c[0]),
      name: c[1],
      asciiName: c[2],
      countryCode: c[8],
      admin1: c[10],
      featureCode: c[7],
      population: Number(c[14] || 0),
      lat: Number(c[4]),
      lng: Number(c[5]),
      elevation: num(c[15]) ?? num(c[16]), // elevation, else the digital elevation model value
      alternates: c[3] ? c[3].split(',') : [], // the raw alternatenames column (every language; the build keeps a few)
    }));
}

/**
 * GeoNames alternateNamesV2 -> Map<geonameid, Map<lang, name>>. Per language: the row with isPreferredName=1, else
 * the first row that is not short, colloquial or historic.
 */
export function parseAlternateNames(tsv, langs = ['de', 'en', 'fr', 'it', 'es']) {
  const want = new Set(langs);
  const out = new Map();
  const rank = new Map();
  for (const l of lines(tsv)) {
    const c = l.split('\t');
    const lang = c[2];
    if (!want.has(lang) || !c[3]) continue;
    const preferred = c[4] === '1';
    if (!preferred && (c[5] === '1' || c[6] === '1' || c[7] === '1')) continue;
    const id = Number(c[1]);
    const key = `${id}|${lang}`;
    const r = preferred ? 2 : 1;
    if ((rank.get(key) ?? 0) >= r) continue;
    rank.set(key, r);
    if (!out.has(id)) out.set(id, new Map());
    out.get(id).set(lang, c[3]);
  }
  return out;
}

/** GeoNames admin1CodesASCII.txt -> Map<'CH.ZH', { key, countryCode, code, name, asciiName, geonameid }>. */
export function parseAdmin1(tsv) {
  return new Map(
    lines(tsv).map((l) => {
      const [key, name, asciiName, id] = l.split('\t');
      const [countryCode, code] = key.split('.');
      return [key, { key, countryCode, code, name, asciiName, geonameid: Number(id) }];
    }),
  );
}

/** GeoNames countryInfo.txt -> Map<ISO2, { iso, iso3, name, capital, continent, population, geonameid }>. */
export function parseCountryInfo(tsv) {
  return new Map(
    lines(tsv)
      .filter((l) => !l.startsWith('#'))
      .map((l) => {
        const c = l.split('\t');
        return [c[0], { iso: c[0], iso3: c[1], name: c[4], capital: c[5], continent: c[8], population: Number(c[7] || 0), geonameid: Number(c[16]) }];
      }),
  );
}

const KREIS_PREFIX = { 43: 'Kreis ', 44: 'Landkreis ' };
/** «München, Landeshauptstadt» -> «München»; «Bautzen / Budyšin, Stadt, Hochschulstadt» -> «Bautzen / Budyšin». */
const beforeComma = (s) => s.split(',')[0].trim();

/**
 * Destatis GV100AD (fixed width text, UTF-8; takes the raw text, not rows). Record 10 = Land, 40 = Kreis, 60 =
 * Gemeinde; Record 60 = Land 2, Regierungsbezirk 1, Kreis 2, Gemeinde 3, Gemeindeverband 4; AGS = the first 8 digits. Unincorporated areas (text key 65/66) are dropped.
 * `kreisName` carries «Landkreis»/«Kreis» for those kinds; `land` is the 2-digit Land key (not GeoNames' admin1).
 */
export function parseDestatis(text) {
  const recs = lines(text);
  const land = new Map();
  const kreis = new Map();
  for (const l of recs) {
    const kind = l.slice(0, 2);
    if (kind === '10') land.set(l.slice(10, 12), l.slice(22, 72).trim());
    if (kind === '40') kreis.set(l.slice(10, 15), { name: beforeComma(l.slice(22, 72)), kind: l.slice(122, 124) });
  }
  return recs
    .filter((l) => l.startsWith('60') && !['65', '66'].includes(l.slice(122, 124)))
    .map((l) => {
      const k = l.slice(10, 15);
      const kr = kreis.get(k);
      const officialName = l.slice(22, 72).trim();
      return {
        ags: k + l.slice(15, 18), // Land+RB+Kreis, then the Gemeinde; the Gemeindeverband (cols 19-22) is not part of the AGS
        name: beforeComma(officialName),
        officialName,
        kreis: k,
        kreisName: kr ? `${KREIS_PREFIX[kr.kind] ?? ''}${kr.name}` : '',
        land: l.slice(10, 12),
        landName: land.get(l.slice(10, 12)) ?? '',
      };
    });
}

/**
 * Statistik Austria: gemliste_knz.csv (Gemeindekennziffer; Wien appears once per Gemeindebezirk, kept once) joined
 * with polbezirke.csv (the 3-digit Bezirk = first 3 digits of the GKZ). Takes both files' text. `land` is the 2-digit
 * Bundesland number (= GeoNames AT admin1).
 */
export function parseStatistikAustria(gemeindenCsv, bezirkeCsv) {
  const bezirkName = new Map();
  const landName = new Map();
  for (const l of lines(bezirkeCsv)) {
    const c = splitLine(l, ';');
    if (!/^\d$/.test(c[0])) continue;
    landName.set(c[0], c[1]);
    if (!bezirkName.has(c[2]) || c[4] === c[2]) bezirkName.set(c[2], c[3]); // the row whose code equals its key is the district itself
  }
  const seen = new Set();
  const out = [];
  for (const l of lines(gemeindenCsv)) {
    const c = splitLine(l, ';');
    if (!/^\d{5}$/.test(c[0]) || seen.has(c[0])) continue;
    seen.add(c[0]);
    out.push({
      gkz: c[0],
      name: c[1],
      bezirk: c[0].slice(0, 3),
      bezirkName: bezirkName.get(c[0].slice(0, 3)) ?? '',
      land: `0${c[0][0]}`,
      landName: landName.get(c[0][0]) ?? '',
    });
  }
  return out;
}
