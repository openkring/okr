// Plan building and plan applying of the shared-places import (spec 2026-12-14-system-city-locations §6–§8, §11).
// Pure apart from the `io` object `applyImportPlan` is handed: no firebase-admin import, no network, no fs. The CLI
// (import-shared-places.mjs) reads Firestore and the sources, calls the builders here, writes the plan file, and on
// `--write` passes the plan and a real Firestore / Storage to `applyImportPlan`. import.test.mjs runs the same code
// against a fake Firestore.
//
// IDEMPOTENCY (re-applying a plan after a partial failure is safe): every write lands on a deterministic target and
// is a merge or a conditional patch, so no progress log is kept.
//  - locations: `set(data, { merge: true })` on the plan's okey (create, update and adopt alike);
//  - parent links: `update({ parentKey })`, the same value again;
//  - reference rewrites: the doc is re-read and patched only while it still holds the old key; a second run finds
//    nothing to change;
//  - album moves: target written with merge and source archived in the SAME batch (atomic); an archived source is
//    skipped, and combining notes is a no-op when the target already contains them;
//  - archiving duplicates: `set({ isArchived: true }, { merge: true })`;
//  - SVG uploads: the same bytes to the same path; avatar docs: merge on `avatars/location.<okey>`;
//  - credits.json: read, merged (existing entries kept), written; the index file: overwritten with the same bytes.
import { createHash } from 'node:crypto';

import { withAddressPath, withIndexText } from './build.logic.mjs';
import { REFERENCE_FIELDS, SYSTEM_TENANT, resolveExisting, sharedDoc } from './match.logic.mjs';
import { applyYearlyChanges } from './update.logic.mjs';
import { creditsEntry, expandSvgEntities, isSafeSvg, pickAvatar, svgUploadBytes } from './wikidata.logic.mjs';

// 2: final-review fixes (folded localities, weather tag kept, albumKeys rewrite, index `o`); a plan built before is refused
export const PLAN_VERSION = 2;
/** A plan older than this is refused: the reference targets were read at dry-run time. */
export const MAX_PLAN_AGE_HOURS = 48;
/**
 * The first release whose clients read the shared places by key instead of loading them in bulk (1.229 §9, final review
 * C1). `--write` refuses until `app-version/app-version.minVersion` is at least this.
 */
export const MIN_CLIENT_VERSION = '7.70.11';
export const LEVELS = ['continent', 'country', 'region', 'district', 'city', 'locality'];
export const BATCH_LIMIT = 400;
export const MAX_INDEX_BYTES = 3 * 1024 * 1024;
export const INDEX_FILE = 'libs/geo/location/data-access/src/assets/places/places-index.json';
export const WIKIMEDIA_DIR = 'general/wikimedia/';
export const CREDITS_PATH = `${WIKIMEDIA_DIR}credits.json`;
export const GEMEINDEN_PREFIX = 'general/gemeinden/';
export const LAENDER_DIR = 'general/laender/';
export const AVATARS = 'avatars';
export const LOCATIONS = 'locations';

// ---- arguments ----------------------------------------------------------------------------------------------------

/** `~` and `~/x` -> the home directory. */
export function expandHome(p, home) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return `${home}/${p.slice(2)}`;
  return p;
}

/**
 * CLI flags. Throws on an unknown flag and when `--write` comes without `--plan=<file>`: a write applies exactly a
 * reviewed plan file and never builds one itself.
 * @returns {{ write: boolean, update: boolean, confirmProposed: boolean, retireGemeinden: boolean, functionsDeployed: boolean, plan?: string }}
 */
export function parseArgs(argv, home) {
  const out = { write: false, update: false, confirmProposed: false, retireGemeinden: false, functionsDeployed: false, plan: undefined };
  for (const a of argv) {
    if (a === '--write') out.write = true;
    else if (a === '--update') out.update = true;
    else if (a === '--confirm-proposed') out.confirmProposed = true;
    else if (a === '--retire-gemeinden') out.retireGemeinden = true;
    else if (a === '--functions-deployed') out.functionsDeployed = true;
    else if (a.startsWith('--plan=')) out.plan = expandHome(a.slice('--plan='.length), home);
    else throw new Error(`unknown argument ${a}`);
  }
  if (out.retireGemeinden && (out.update || out.confirmProposed || out.plan)) throw new Error('--retire-gemeinden stands alone (with --write to delete); it takes no plan');
  if (out.functionsDeployed && !out.write) throw new Error('--functions-deployed belongs to --write (import or --retire-gemeinden)');
  if (out.retireGemeinden && out.write && !out.functionsDeployed) {
    throw new Error(`--retire-gemeinden --write needs --functions-deployed: deleting the files before the new onLocationWritten is live breaks the old trigger. Order: ${RETIRE_ORDER}`);
  }
  if (out.write && !out.plan && !out.retireGemeinden) throw new Error('--write needs --plan=<file>: it applies exactly a reviewed plan');
  if (out.write && !out.retireGemeinden && !out.functionsDeployed) {
    throw new Error(`--write needs --functions-deployed: with the old energyFiguresFetch / onLocationWritten / scheduledWeatherFetch still live, the import makes them read and write the shared places. Order: ${IMPORT_ORDER}`);
  }
  if (out.write && out.update) throw new Error('--update builds a plan; apply it with --write --plan=<file> alone');
  if (out.write && out.confirmProposed) throw new Error('--confirm-proposed belongs to the dry run that builds the plan');
  return out;
}

// ---- small helpers ------------------------------------------------------------------------------------------------

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const levelOf = (type) => {
  const i = LEVELS.indexOf(type);
  return i < 0 ? LEVELS.length : i;
};
/** Firestore rejects `undefined`; the okey is the doc id and never a field. */
export function toFirestore(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc)) if (k !== 'okey' && v !== undefined) out[k] = v;
  return out;
}

/** The value at a dotted path ('properties.zoom.locationKey'). */
export function getPath(obj, path) {
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

export const intersects = (a = [], b = []) => a.some((t) => b.includes(t));

// ---- reference rewrites (spec §7.4) -------------------------------------------------------------------------------

/**
 * The new value of one field after replacing `oldKey` by `newKey`, or undefined when the field does not hold `oldKey`.
 * Lists are deduped after the rewrite (a list that held both keys keeps one entry, first position wins); an avatar
 * list only rewrites and dedupes entries of modelType 'location'.
 */
export function rewriteValue(kind, value, oldKey, newKey) {
  if (kind === 'string') return value === oldKey ? newKey : undefined;
  if (kind === 'string-list') {
    if (!Array.isArray(value) || !value.includes(oldKey)) return undefined;
    return [...new Set(value.map((v) => (v === oldKey ? newKey : v)))];
  }
  if (kind === 'avatar-list') {
    if (!Array.isArray(value) || !value.some((v) => v?.modelType === 'location' && v?.key === oldKey)) return undefined;
    const seen = new Set();
    const out = [];
    for (const v of value) {
      const isLoc = v?.modelType === 'location';
      const next = isLoc && v.key === oldKey ? { ...v, key: newKey } : v;
      if (isLoc) {
        if (seen.has(next.key)) continue;
        seen.add(next.key);
      }
      out.push(next);
    }
    return out;
  }
  throw new Error(`rewriteValue: kind ${kind} is not a field rewrite`);
}

/**
 * The update patch (`{ 'dotted.path': value }`) of one doc for every field rewrite that applies to it, applied in
 * order so a doc touched by two merges gets one consistent patch. Only rewrites whose `tenants` intersect the doc's
 * `tenants` count. Returns undefined when nothing changes.
 */
export function rewritePatch(data, rewrites) {
  if (!data) return undefined;
  const values = new Map();
  for (const rw of rewrites) {
    if (rw.kind === 'doc-id') continue;
    if (!intersects(data.tenants ?? [], rw.tenants)) continue;
    const cur = values.has(rw.field) ? values.get(rw.field) : getPath(data, rw.field);
    const next = rewriteValue(rw.kind, cur, rw.oldKey, rw.newKey);
    if (next !== undefined) values.set(rw.field, next);
  }
  return values.size ? Object.fromEntries(values) : undefined;
}

/** The album id after the move: `tenant__author__location__<old>` -> `..._<new>`; built from the fields otherwise. */
export function movedAlbumId(id, data, oldKey, newKey) {
  const suffix = `__location__${oldKey}`;
  if (id.endsWith(suffix)) return `${id.slice(0, -suffix.length)}__location__${newKey}`;
  return `${data.tenants?.[0] ?? ''}__${data.authorKey ?? ''}__location__${newKey}`;
}

/**
 * Moving a location album to the merged place's id (REFERENCE_FIELDS kind 'doc-id', rule «move the doc to the new
 * id; when that id already exists, combine the two albums»). Combining keeps the target's title and ref and appends
 * the source's notes once. The source is archived (never deleted). Returns undefined when the album does not apply
 * (other kind, other key, already archived, tenants outside the rewrite).
 * @returns {{ targetId: string, target: object, merge: boolean, sourcePatch: { isArchived: true } } | undefined}
 */
export function planAlbumMove(sourceId, source, rewrite, existingTarget) {
  if (!source || source.isArchived) return undefined;
  for (const [path, value] of Object.entries(rewrite.where ?? {})) if (getPath(source, path) !== value) return undefined;
  if (getPath(source, rewrite.field) !== rewrite.oldKey) return undefined;
  if (!intersects(source.tenants ?? [], rewrite.tenants)) return undefined;
  const targetId = movedAlbumId(sourceId, source, rewrite.oldKey, rewrite.newKey);
  if (existingTarget && !existingTarget.isArchived) {
    const notes = String(existingTarget.notes ?? '');
    const add = String(source.notes ?? '').trim();
    const combined = add && !notes.includes(add) ? (notes ? `${notes}\n\n${add}` : add) : notes;
    return { targetId, target: { notes: combined }, merge: true, sourcePatch: { isArchived: true } };
  }
  const { ref, ...rest } = source;
  return {
    targetId,
    target: { ...rest, ref: { ...(ref ?? {}), key: rewrite.newKey }, isArchived: false },
    merge: false,
    sourcePatch: { isArchived: true },
  };
}

/**
 * Doc paths each rewrite touches, from docs read in the dry run (`{ path, collection, data }`; sections of mailPages
 * carry collection 'sections'). Returns the rewrites with `targets: string[]` (sorted). Tenant filtering applies.
 */
export function withTargets(rewrites, docsByCollection) {
  return rewrites.map((rw) => {
    const docs = docsByCollection.get(rw.collection) ?? [];
    const targets = [];
    for (const d of docs) {
      if (rw.kind === 'doc-id') {
        if (planAlbumMove(d.id ?? d.path.split('/').pop(), d.data, rw, undefined)) targets.push(d.path);
      } else if (rewritePatch(d.data, [rw])) targets.push(d.path);
    }
    return { ...rw, targets: targets.sort() };
  });
}

/**
 * References per location okey over REFERENCE_FIELDS (every tenant; a doc that lists a key twice counts once per
 * field). Only `okeys` are counted. Album ids are not counted twice: the album's `ref.key` is its reference.
 */
export function countReferences(docsByCollection, okeys) {
  const want = new Set(okeys);
  const counts = new Map();
  const add = (k) => { if (want.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1); };
  for (const f of REFERENCE_FIELDS) {
    if (f.count === false) continue;
    for (const d of docsByCollection.get(f.collection) ?? []) {
      if (f.where && Object.entries(f.where).some(([p, v]) => getPath(d.data, p) !== v)) continue;
      const v = getPath(d.data, f.path);
      if (f.kind === 'string' || f.kind === 'doc-id') { if (typeof v === 'string') add(v); }
      else if (f.kind === 'string-list') { if (Array.isArray(v)) for (const k of new Set(v)) add(k); }
      else if (f.kind === 'avatar-list' && Array.isArray(v)) {
        for (const k of new Set(v.filter((x) => x?.modelType === 'location').map((x) => x.key))) add(k);
      }
    }
  }
  return counts;
}

/** The field paths to read per collection for counting and rewriting (plus `tenants`, `isArchived`). */
export function referenceSelects() {
  const out = new Map();
  for (const f of REFERENCE_FIELDS) {
    const s = out.get(f.collection) ?? new Set(['tenants', 'isArchived']);
    s.add(f.path);
    if (f.where) for (const p of Object.keys(f.where)) s.add(p);
    out.set(f.collection, s);
  }
  return new Map([...out].map(([c, s]) => [c, [...s].sort()]));
}

// ---- the plan -----------------------------------------------------------------------------------------------------

/**
 * Location writes sorted top level first (continent … locality), then by okey; ties keep create < update < adopt.
 * @param {{ okey: string, type: string, op: string, data: object }[]} writes
 */
export function sortWrites(writes) {
  const opRank = { create: 0, update: 1, adopt: 2 };
  return [...writes].sort((a, b) => levelOf(a.type) - levelOf(b.type) || a.okey.localeCompare(b.okey) || opRank[a.op] - opRank[b.op]);
}

/**
 * Batches of at most `size` writes that never mix two levels, in level order: when a batch commits, every parent it
 * points to was committed by an earlier batch (or is a tenant doc that exists already).
 */
export function batchByLevel(writes, size = BATCH_LIMIT) {
  const out = [];
  let cur = [];
  let level;
  for (const w of sortWrites(writes)) {
    const l = levelOf(w.type);
    if (cur.length && (cur.length >= size || l !== level)) { out.push(cur); cur = []; }
    level = l;
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Fixed-size chunks. */
export function chunks(list, size = BATCH_LIMIT) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** An entry with `proposed: true` belongs only to a plan built with `--confirm-proposed`. */
export function assertNoUnconfirmedProposal(adoption) {
  if (!adoption) return;
  const bad = (adoption.entries ?? []).find((e) => e.proposed === true);
  if (bad && adoption.confirmProposed !== true) throw new Error(`proposed entry ${bad.okey} in a plan built without --confirm-proposed`);
}

/**
 * Location writes of an import: the creates and updates of `planDiff` plus one adopt per adopted tenant doc. Every
 * write is the shared doc (sharedDoc: tenants ['system'], tags '' and notes '' cleared, `parentKey` set); aliases are
 * not a field, they live in `index`.
 */
export function locationWrites(diff, adoption) {
  assertNoUnconfirmedProposal(adoption);
  const writes = [];
  for (const r of diff.creates) writes.push({ okey: r.okey, type: r.type, op: 'create', data: toFirestore(sharedDoc(r)) });
  for (const u of diff.updates) writes.push({ okey: u.okey, type: u.row.type, op: 'update', changes: u.changes, data: toFirestore(sharedDoc(u.row)) });
  for (const e of adoption?.entries ?? []) {
    if (e.action !== 'adopt') continue;
    writes.push({ okey: e.okey, type: e.doc.type, op: 'adopt', rowOkey: e.rowOkey, data: toFirestore(e.doc) });
  }
  const seen = new Set();
  for (const w of writes) {
    if (seen.has(w.okey)) throw new Error(`two writes for location ${w.okey}`);
    seen.add(w.okey);
    if (JSON.stringify(w.data.tenants) !== JSON.stringify([SYSTEM_TENANT])) throw new Error(`write ${w.okey} is not a shared doc`);
  }
  return sortWrites(writes);
}

/** Merges of the adoption plan with the doc paths every rewrite touches. */
export function mergesWithTargets(adoption, docsByCollection) {
  assertNoUnconfirmedProposal(adoption);
  return (adoption?.entries ?? [])
    .filter((e) => e.action === 'merge')
    .map((e) => ({ okey: e.okey, into: e.into, rowOkey: e.rowOkey, tenants: e.tenants, refCount: e.refCount, references: withTargets(e.references, docsByCollection) }));
}

/** Tenant places that only get a `parentKey`. */
export const parentLinks = (adoption) =>
  (adoption?.entries ?? []).filter((e) => e.action === 'parent-only').map((e) => ({ okey: e.okey, parentKey: e.parentKey }));

const round = (n, d = 5) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : 0);

/**
 * The app's search index (PlaceIndexEntry `{ k, o?, n, a, p, t, lat, lng }`), one entry per row with `k` = the FINAL okey
 * (an adopted row keeps the tenant okey). Aliases exclude the name and are deduped; sorted by okey.
 * @param {import('./build.logic.mjs').SharedRow[]} rows  rows with their ORIGINAL okeys
 * @param {Map<string, string>} okeyMap  row okey -> final okey (applyPlan's okeyMap)
 * @param {Map<string, string>} [canonicalByFinal]  final okey -> generated okey, for rows that already carry their final
 *   okey (the yearly update; see canonicalOkeys)
 */
export function indexEntries(rows, okeyMap = new Map(), canonicalByFinal = new Map()) {
  const canonical = (r) => {
    const fin = okeyMap.get(r.okey) ?? r.okey;
    if (fin !== r.okey) return r.okey;
    const c = canonicalByFinal.get(fin);
    return c && c !== fin ? c : undefined;
  };
  const out = rows.map((r) => ({
    k: okeyMap.get(r.okey) ?? r.okey,
    // `o`: the generated canonical okey, only when the final okey differs (an adopted place keeps the tenant okey; the
    // diary picker looks a municipality up as `ch-<bfsNr>`, final review I1)
    ...(canonical(r) ? { o: canonical(r) } : {}),
    n: r.name,
    a: [...new Set((r.aliases ?? []).filter((a) => a && a !== r.name))].sort(),
    p: r.address ?? '',
    t: r.type,
    lat: round(r.latitude),
    lng: round(r.longitude),
  }));
  const keys = new Set();
  for (const e of out) {
    if (keys.has(e.k)) throw new Error(`index: okey ${e.k} twice`);
    keys.add(e.k);
  }
  return out.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
}

/** The index file text: one entry per line, so diffs stay readable; deterministic for the same entries. */
export function serializeIndex(entries) {
  const sorted = [...entries].sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  const text = `[\n${sorted.map((e) => JSON.stringify({ k: e.k, ...(e.o ? { o: e.o } : {}), n: e.n, a: e.a, p: e.p, t: e.t, lat: e.lat, lng: e.lng })).join(',\n')}\n]\n`;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_INDEX_BYTES) throw new Error(`places index is ${bytes} bytes, above ${MAX_INDEX_BYTES}`);
  return text;
}

// ---- avatars (spec §8.2) ------------------------------------------------------------------------------------------

/**
 * ISO 3166-1 alpha-2 -> file name (without .svg) of the existing country flags in Storage `general/laender/`
 * (listed read-only with the admin SDK on 2026-12-14: 205 files). Files without an ISO code (abchasien, nordcypern,
 * suedossetien, uno, var) are left out; a country without a file takes its Wikidata flag.
 */
export const LAENDER_FILES = {
  AD: 'andorra', AF: 'afghanistan', AG: 'antiguaBarbuda', AL: 'albanien', AM: 'armenien', AO: 'angola',
  AR: 'argentinien', AT: 'oesterreich', AU: 'australien', AZ: 'aserbaidschan', BA: 'bosnienHerzegovina', BB: 'barbados',
  BD: 'bangladesh', BE: 'belgien', BF: 'burkinafaso', BG: 'bulgarien', BH: 'bahrain', BI: 'burundi', BJ: 'benin',
  BN: 'brunei', BO: 'bolivien', BR: 'brasilien', BS: 'bahamas', BT: 'bhutan', BW: 'botswana', BY: 'weissrussland',
  BZ: 'belize', CA: 'kanada', CD: 'kongoDR', CF: 'zentralafrikanischerepublik', CG: 'kongoRepublik', CH: 'schweiz',
  CI: 'elfenbeinkueste', CK: 'cookinseln', CL: 'chile', CM: 'kamerun', CN: 'china', CO: 'kolumbien', CR: 'costarica',
  CU: 'kuba', CV: 'kapverde', CY: 'zypern', CZ: 'tschechien', DE: 'deutschland', DJ: 'dschibuti', DK: 'daenemark',
  DM: 'dominica', DO: 'dominikanischeRepublik', DZ: 'algerien', EC: 'ecuador', EE: 'estland', EG: 'aegypten',
  EH: 'westsahara', ER: 'eritrea', ES: 'spanien', ET: 'aethiopien', FI: 'finnland', FJ: 'fidji', FM: 'mikronesien',
  FR: 'frankreich', GA: 'gabun', GB: 'uk', GD: 'grenada', GE: 'georgien', GH: 'ghana', GM: 'gambia', GN: 'guinea',
  GQ: 'aerqutorialguinea', GR: 'griechenland', GT: 'guatemala', GW: 'guineaBissau', GY: 'guyana', HN: 'honduras',
  HR: 'kroatien', HT: 'haiti', HU: 'ungarn', ID: 'indonesien', IE: 'irland', IL: 'israel', IN: 'indien', IQ: 'irak',
  IR: 'iran', IS: 'island', IT: 'italien', JM: 'jamaika', JO: 'jordanien', JP: 'japan', KE: 'kenia', KG: 'kirgistan',
  KH: 'kambodscha', KI: 'kiribati', KM: 'komoren', KN: 'stkittsNevis', KP: 'nordkorea', KR: 'suedkorea', KW: 'kuwait',
  KZ: 'kasachstan', LA: 'laos', LB: 'libanon', LC: 'stlucia', LI: 'liechtenstein', LK: 'srilanka', LR: 'liberia',
  LS: 'lesotho', LT: 'litauen', LU: 'luxemburg', LV: 'lettland', LY: 'libyen', MA: 'marokko', MC: 'monaco',
  MD: 'moldau', ME: 'montenegro', MG: 'madagascar', MH: 'marshallinseln', MK: 'nordmazedonien', ML: 'mali',
  MM: 'myanmar', MN: 'mongolei', MR: 'mauretanien', MT: 'malta', MU: 'mauritius', MV: 'malediven', MW: 'malawi',
  MX: 'mexiko', MY: 'malaysia', MZ: 'mosambique', NA: 'namibia', NE: 'niger', NG: 'nigeria', NI: 'nicaragua',
  NL: 'niederlande', NO: 'norwegen', NP: 'nepal', NR: 'nauru', NU: 'niue', NZ: 'neuseeland', OM: 'oman', PA: 'panama',
  PE: 'peru', PG: 'papuaNeuguinea', PH: 'philippinien', PK: 'pakistan', PL: 'polen', PS: 'palaestina', PT: 'portugal',
  PW: 'palau', PY: 'paraguay', QA: 'katar', RO: 'rumaenien', RS: 'serbien', RU: 'russland', RW: 'ruanda',
  SA: 'saudiarabien', SB: 'salomonen', SC: 'seychellen', SD: 'sudan', SE: 'schweden', SG: 'singapur', SI: 'slowenien',
  SK: 'slowakei', SL: 'sierraLeone', SM: 'sanmarino', SN: 'senegal', SO: 'somalia', SR: 'surinam', SS: 'suedsudan',
  ST: 'saotomePrincipe', SV: 'elsalvador', SY: 'syrien', SZ: 'eswatini', TD: 'tschad', TG: 'togo', TH: 'thailand',
  TJ: 'tadschikistan', TL: 'osttimor', TM: 'turkmenistan', TN: 'tunesien', TO: 'tonga', TR: 'tuerkei',
  TT: 'trinidadTobago', TV: 'tuvalu', TW: 'taiwan', TZ: 'tansania', UA: 'ukraine', UG: 'uganda', US: 'usa',
  UY: 'uruguay', UZ: 'usbekistan', VA: 'vatikan', VC: 'stvincentGrenadines', VE: 'venezuela', VN: 'vietnam',
  VU: 'vanuatu', WS: 'samoa', XK: 'kosovo', YE: 'jemen', ZA: 'suedafrika', ZM: 'sambia', ZW: 'simbabwe',
};

/** The `general/laender/` path of a country row, when the file exists (`files`: the names in Storage, without .svg). */
export function laenderPath(countryRow, files) {
  const iso = countryRow?.properties?.find((p) => p.key === 'iso3166_1')?.value;
  const name = iso ? LAENDER_FILES[String(iso).toUpperCase()] : undefined;
  return name && files.has(name) ? `${LAENDER_DIR}${name}.svg` : undefined;
}

/**
 * The picture of a place (spec §8.2, the table wins over pickAvatar for countries): a country uses its existing
 * `general/laender/<land>.svg` (no upload, no credit); every other level walks pickAvatar's chain below the country,
 * and when that finds nothing it takes the country's picture. A country without a laender file keeps the Wikidata
 * flag. Returns `{ storagePath, qid?, file? }`; `qid`/`file` only for a Wikimedia picture.
 */
export function pickPlaceAvatar(row, pictures, parents, laenderFiles) {
  if (!row || row.type === 'continent') return undefined;
  const country = (r) => {
    for (let cur = r, i = 0; cur && i < 10; cur = parents.get(cur.parentKey), i++) if (cur.type === 'country') return cur;
    return undefined;
  };
  const wikimedia = (p) => (p ? { storagePath: `${WIKIMEDIA_DIR}${p.qid}.svg`, qid: p.qid, file: p.file } : undefined);
  const countryPick = (c) => {
    if (!c) return undefined;
    const own = laenderPath(c, laenderFiles);
    return own ? { storagePath: own } : wikimedia(pickAvatar(c, pictures, parents));
  };
  if (row.type === 'country') return countryPick(row);
  const belowCountry = new Map([...parents].filter(([, r]) => r.type !== 'country' && r.type !== 'continent'));
  return wikimedia(pickAvatar(row, pictures, belowCountry)) ?? countryPick(country(row));
}

/** Countries without a `general/laender/` file (listed by the dry run; they keep the Wikidata flag). */
export function laenderMisses(rows, laenderFiles) {
  return rows.filter((r) => r.type === 'country' && !laenderPath(r, laenderFiles))
    .map((r) => ({ okey: r.okey, name: r.name, iso: r.properties?.find((p) => p.key === 'iso3166_1')?.value ?? '' }))
    .sort((a, b) => a.okey.localeCompare(b.okey));
}

/**
 * One Wikimedia file per Q-id (spec 1.229 §8.2): the upload `general/wikimedia/<qid>.svg` and its
 * credits.json entry must name the same file. Several rows can share a Q-id (Macau Q14773 is a
 * country and a city) and pick different files; the highest-level row (then the smallest okey)
 * whose pick is usable decides for all of them. `picks`: [{okey, type, qid, file}]; `usable(file)`
 * says whether the file passed the licence and safety checks. Returns Map qid → file.
 */
export function wikimediaDecisions(picks, usable) {
  const level = (t) => { const i = LEVELS.indexOf(t); return i < 0 ? LEVELS.length : i; };
  const ordered = picks.filter((p) => p.qid && p.file)
    .sort((a, b) => level(a.type) - level(b.type) || a.okey.localeCompare(b.okey));
  const out = new Map();
  for (const p of ordered) if (!out.has(p.qid) && usable(p.file)) out.set(p.qid, p.file);
  return out;
}

/**
 * Uploads, credits, avatar picks and report rows from the resolved pictures. `picks`: Map row okey →
 * pickPlaceAvatar result; `svgs`: Map file → {svgPath, sha256} of the usable files; `meta`: Map file →
 * Commons extmetadata; `okeyMap`: row okey → final okey. A pick without `file` is our own
 * general/laender flag (no upload, no credit).
 */
export function assembleAvatars(rows, picks, svgs, meta, okeyMap = new Map()) {
  const decided = wikimediaDecisions(
    rows.flatMap((r) => { const p = picks.get(r.okey); return p?.file ? [{ okey: r.okey, type: r.type, qid: p.qid, file: p.file }] : []; }),
    (file) => svgs.has(file),
  );
  const uploads = new Map();
  const credits = {};
  const perRow = [];
  const finalPicks = [];
  for (const r of rows) {
    const p = picks.get(r.okey);
    if (!p) continue;
    const okey = okeyMap.get(r.okey) ?? r.okey;
    if (!p.file) {
      finalPicks.push({ okey, storagePath: p.storagePath });
      perRow.push({ okey, type: r.type, qid: '-', file: p.storagePath, licence: 'own file', author: '' });
      continue;
    }
    const file = decided.get(p.qid); // one file per Q-id: upload and credit always name the same file
    if (!file) continue;
    finalPicks.push({ okey, qid: p.qid, storagePath: p.storagePath });
    const credit = creditsEntry(meta.get(file), file);
    credits[p.qid] = credit;
    if (!uploads.has(p.qid)) uploads.set(p.qid, { qid: p.qid, file, storagePath: `${WIKIMEDIA_DIR}${p.qid}.svg`, ...svgs.get(file) });
    perRow.push({ okey, type: r.type, qid: p.qid, file, licence: credit.licence, author: credit.author });
  }
  return {
    uploads: [...uploads.values()].sort((a, b) => a.qid.localeCompare(b.qid)),
    credits: Object.fromEntries(Object.entries(credits).sort()),
    perRow: perRow.sort((a, b) => a.okey.localeCompare(b.okey)),
    finalPicks,
  };
}

/**
 * Avatar docs to write: one per shared doc whose picked picture is not already its avatar. A hand-uploaded picture
 * (a storagePath outside `general/`) is never replaced.
 * @param {{ okey: string, qid?: string, storagePath?: string }[]} picks  final okey and the picture (a Q-id's Wikimedia file, or a storagePath)
 * @param {Map<string, { storagePath?: string }>} existingAvatars  avatar doc id -> data
 */
export function avatarWrites(picks, existingAvatars) {
  const out = [];
  const skipped = [];
  for (const p of picks) {
    const storagePath = p.storagePath ?? `${WIKIMEDIA_DIR}${p.qid}.svg`;
    const cur = existingAvatars.get(`location.${p.okey}`);
    if (cur?.storagePath && !cur.storagePath.startsWith('general/')) { skipped.push({ okey: p.okey, storagePath: cur.storagePath }); continue; }
    if (cur?.storagePath === storagePath && !cur.isArchived) continue;
    out.push({ okey: p.okey, ...(p.qid ? { qid: p.qid } : {}), storagePath });
  }
  return { writes: out.sort((a, b) => a.okey.localeCompare(b.okey)), skipped };
}

/** Avatar docs that still point to `general/gemeinden/` once the plan's avatar writes are applied (spec §8.2, Task 15). */
export function gemeindenLeft(existingAvatars, avatarWritesList) {
  const replaced = new Set(avatarWritesList.map((a) => `location.${a.okey}`));
  return [...existingAvatars]
    .filter(([id, d]) => !replaced.has(id) && !d.isArchived && String(d.storagePath ?? '').startsWith(GEMEINDEN_PREFIX))
    .map(([id, d]) => ({ id, storagePath: d.storagePath }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export const IMPORT_ORDER = 'deploy functions from HEAD (energyFiguresFetch, onLocationWritten, scheduledWeatherFetch, places gateway; grep each Successful line) -> release every app -> raise app-version minVersion -> import dry run -> --write --plan=<file> --functions-deployed';
export const RETIRE_ORDER = 'deploy functions -> import --write --plan=<file> --functions-deployed -> backfill dry run / --write (tenant avatars) -> --retire-gemeinden -> --retire-gemeinden --write --functions-deployed';
export const BACKFILL_COMMAND = 'pnpm exec esbuild scripts/backfill-location-avatars.ts --bundle --platform=node --packages=external --format=cjs --outfile=dist/scripts/backfill-location-avatars.cjs && node dist/scripts/backfill-location-avatars.cjs   # dry run; then again with --write';

/**
 * `--retire-gemeinden` (spec §8.2): the alpenfahnen PNGs under `general/gemeinden/` go only once no live location
 * avatar points into them. Pure decision; the CLI lists, counts and deletes. Every avatar doc pointing there (archived
 * ones too: a doc left on a deleted file is a broken picture) is labelled:
 *   orphan  no location doc: never blocks; with `write` the avatar doc (never a location) is deleted first
 *   shared  the location is a shared place: blocks, reported with okey and name for manual handling
 *   tenant  a tenant place: blocks; the backfill script re-points it
 * @param {Iterable<[string, {storagePath?: string}]>} avatars every location avatar doc (all tenants), id `location.<okey>`
 * @param {Map<string, {tenants?: string[], type?: string, name?: string}>} locations location docs by okey
 * @param {boolean} write
 * @returns {{ action: 'refuse'|'delete'|'dry-run', orphans: object[], blocking: object[], deleteOrphans: boolean }}
 *   refuse: shared / tenant avatars remain (exit non-zero, prefix kept); delete: none block and write;
 *   dry-run: none block, no write. deleteOrphans: the orphan avatar docs are to be deleted now (write only).
 */
export function planRetireGemeinden(avatars, locations, write) {
  const labelled = [...avatars]
    .filter(([, d]) => String(d.storagePath ?? '').startsWith(GEMEINDEN_PREFIX))
    .map(([id, d]) => {
      const okey = id.replace(/^location\./, '');
      const loc = locations.get(okey);
      const kind = !loc ? 'orphan' : (loc.tenants ?? []).includes('system') && LEVELS.includes(loc.type) ? 'shared' : 'tenant';
      return { id, okey, storagePath: d.storagePath, kind, ...(loc?.name ? { name: loc.name } : {}) };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const orphans = labelled.filter((x) => x.kind === 'orphan');
  const blocking = labelled.filter((x) => x.kind !== 'orphan');
  return {
    action: blocking.length ? 'refuse' : write ? 'delete' : 'dry-run',
    orphans,
    blocking,
    deleteOrphans: write && orphans.length > 0,
  };
}

/** Counts for the report and the commit body. */
export function planCounts(plan) {
  const perLevel = {};
  const perOp = {};
  for (const w of plan.locationWrites) {
    perLevel[w.type] = (perLevel[w.type] ?? 0) + 1;
    perOp[w.op] = (perOp[w.op] ?? 0) + 1;
  }
  const perAction = {};
  for (const e of plan.adoption?.entries ?? []) perAction[e.action] = (perAction[e.action] ?? 0) + 1;
  return {
    rows: plan.rowCount,
    perLevel,
    perOp,
    perAction,
    proposals: perAction.proposal ?? 0,
    unmatched: (plan.adoption?.entries ?? []).filter((e) => e.action === 'leave' && e.reason === 'no-match').length,
    parentLinks: plan.parentLinks.length,
    merges: plan.merges.length,
    rewriteTargets: plan.merges.reduce((n, m) => n + m.references.reduce((k, r) => k + r.targets.length, 0), 0),
    uploads: plan.uploads.length,
    avatars: plan.avatars.length,
    avatarsLaender: plan.avatars.filter((a) => a.storagePath.startsWith(LAENDER_DIR)).length,
    laenderMisses: plan.review?.laenderMisses?.length ?? 0,
    credits: Object.keys(plan.credits).length,
    indexEntries: plan.index.entries.length,
    indexBytes: Buffer.byteLength(serializeIndex(plan.index.entries), 'utf8'),
  };
}

// ---- the yearly update (spec §11.3) --------------------------------------------------------------------------------

/** Aliases of a stored doc: from the committed index file when it lists the okey, else the words of `index` after «a:». */
function aliasesOf(doc, aliasesByOkey) {
  const known = aliasesByOkey?.get(doc.okey);
  if (known) return [...known];
  const tail = String(doc.index ?? '').split(' a:')[1] ?? '';
  return tail.split(/\s+/).filter(Boolean);
}

/**
 * The stored shared docs as SharedRows (`planYearlyUpdate`'s oldRows): non-archived `system` docs of the six levels.
 * @param {Map<string, string[]>} [aliasesByOkey]  `k -> a` of the committed places-index.json
 */
export function storedRows(docs, aliasesByOkey) {
  return docs
    .filter((d) => (d.tenants ?? []).includes(SYSTEM_TENANT) && !d.isArchived && LEVELS.includes(d.type))
    .map((d) => ({
      okey: d.okey, type: d.type, parentKey: d.parentKey ?? '', name: d.name, address: d.address ?? '',
      latitude: d.latitude, longitude: d.longitude, seaLevel: d.seaLevel, index: d.index ?? '',
      properties: (Array.isArray(d.properties) ? d.properties : []).map((p) => ({ key: p.key, value: String(p.value) })),
      aliases: aliasesOf(d, aliasesByOkey),
    }))
    .sort((a, b) => a.okey.localeCompare(b.okey));
}

/** Final okey -> generated okey of every stored doc that does not carry its generated okey (an adopted place). */
export function canonicalOkeys(freshRows, stored) {
  const out = new Map();
  for (const [gen, fin] of resolveExisting(freshRows, stored)) if (gen !== fin) out.set(fin, gen);
  return out;
}

/**
 * Fresh rows under the okeys they are stored with: an adopted place keeps its tenant okey, and planYearlyUpdate
 * matches non-municipalities by okey, so without this a stored adopted world city would be an orphan plus a create.
 */
export function alignFreshRows(freshRows, stored) {
  const map = resolveExisting(freshRows, stored);
  return freshRows.map((r) => ({ ...r, okey: map.get(r.okey) ?? r.okey, parentKey: map.get(r.parentKey) ?? r.parentKey }));
}

/**
 * The stored rows after the yearly changes, with address paths recomputed and the search text recomputed only for
 * created and renamed rows (an unchanged row keeps its stored `index`, so alias order never causes a write).
 */
export function finalUpdateRows(oldRows, changes) {
  const touched = new Set(changes.filter((c) => c.change === 'rename').map((c) => c.okey));
  for (const c of changes) if (c.change === 'create') touched.add(c.row.okey);
  return withAddressPath(applyYearlyChanges(oldRows, changes)).map((r) => (touched.has(r.okey) ? withIndexText(r) : r));
}

// ---- applying a plan ----------------------------------------------------------------------------------------------

// ---- write preconditions (final review C1, I2) -------------------------------------------------------------------

/** -1, 0 or 1; a missing or non-numeric part counts as 0 («7.70» = «7.70.0»). */
export function compareSemver(a, b) {
  const parts = (v) => String(v ?? '').split('.').map((x) => Number.parseInt(x, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length, 3); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Refuses the write while clients older than MIN_CLIENT_VERSION may still run: they load every `system` location
 * (~14,000 billed reads per list or picker open). `appVersion` is the `app-version/app-version` doc data (or undefined).
 */
export function assertClientsReleased(appVersion) {
  const min = appVersion?.minVersion;
  if (min && compareSemver(min, MIN_CLIENT_VERSION) >= 0) return;
  throw new Error(
    `app-version minVersion is ${min ?? 'missing'}, below ${MIN_CLIENT_VERSION}: older clients would load all shared places on every list or picker open. `
    + `Release all apps (${MIN_CLIENT_VERSION} or newer), then raise app-version/app-version.minVersion to that version, then run --write again. `
    + 'Native store builds (Android / iOS) ignore minVersion: check which native builds are installed before the write.',
  );
}

/** Refuses a plan whose `createdAt` is missing, unreadable, in the future or older than MAX_PLAN_AGE_HOURS. */
export function assertPlanFresh(plan, now = Date.now()) {
  const t = Date.parse(plan?.createdAt ?? '');
  if (!Number.isFinite(t)) throw new Error(`plan has no valid createdAt («${plan?.createdAt}»); run the dry run again`);
  const ageH = (now - t) / 3600e3;
  if (ageH < -1) throw new Error(`plan createdAt ${plan.createdAt} lies in the future; run the dry run again`);
  if (ageH > MAX_PLAN_AGE_HOURS) throw new Error(`plan is ${Math.round(ageH)} h old; run the dry run again so the reference targets are current`);
}

/**
 * Checks a plan before anything is written: version, no unconfirmed proposal, every write a shared doc, no write
 * on the okey of a listed proposal, every upload a Q-id path.
 */
export function validatePlan(plan) {
  if (plan?.version !== PLAN_VERSION) throw new Error(`plan version ${plan?.version} is not ${PLAN_VERSION}`);
  assertNoUnconfirmedProposal(plan.adoption);
  if (!plan.adoption?.confirmProposed) {
    const proposals = new Set((plan.adoption?.entries ?? []).filter((e) => e.action === 'proposal').map((e) => e.okey));
    for (const w of plan.locationWrites) if (proposals.has(w.okey)) throw new Error(`write on ${w.okey}, an unconfirmed proposal`);
    for (const m of plan.merges) if (proposals.has(m.okey)) throw new Error(`merge of ${m.okey}, an unconfirmed proposal`);
  }
  for (const w of plan.locationWrites) {
    if (JSON.stringify(w.data?.tenants) !== JSON.stringify([SYSTEM_TENANT])) throw new Error(`write ${w.okey} is not a shared doc`);
  }
  for (const a of plan.avatars) {
    const ok = /^general\/wikimedia\/Q\d+\.svg$/.test(a.storagePath) || /^general\/laender\/[A-Za-z]+\.svg$/.test(a.storagePath);
    if (!ok) throw new Error(`bad avatar path ${a.storagePath}`);
  }
  for (const u of plan.uploads) if (u.storagePath !== `${WIKIMEDIA_DIR}${u.qid}.svg` || !/^Q\d+$/.test(u.qid)) throw new Error(`bad upload ${u.storagePath}`);
}

/**
 * Applies a plan exactly; no download, no matching. `io`:
 *   db                      Firestore-like: collection(c).doc(id), doc(path), batch(), getAll(...refs)
 *   readSvg(path)           the cached SVG text the dry run checked
 *   upload(storagePath, bytes, contentType)
 *   readCredits()           the existing credits.json object, or null
 *   writeCredits(obj)
 *   writeIndex(text)
 *   log(msg), pause()       optional
 * Order: locations top level first (batches of ≤ 400, one level per batch), reference rewrites, album moves, archived
 * duplicates, SVG uploads, avatar docs, parent links of tenant places (after the avatars, so the trigger finds its
 * parent's avatar), credits.json, the index file.
 */
export async function applyImportPlan(plan, io) {
  validatePlan(plan);
  const { db } = io;
  const log = io.log ?? (() => {});
  const pause = io.pause ?? (async () => {});
  const size = io.batchSize ?? BATCH_LIMIT;
  const loc = (okey) => db.collection(LOCATIONS).doc(okey);
  const getAll = async (refs) => {
    const out = [];
    for (const c of chunks(refs, size)) if (c.length) out.push(...(await db.getAll(...c)));
    return out;
  };
  const stats = { locations: 0, parentLinks: 0, rewrites: 0, albums: 0, archived: 0, uploads: 0, avatars: 0 };

  // 0. preflight: the tenant docs the plan adopts, merges and links must still exist
  const mustExist = [...new Set([
    ...plan.locationWrites.filter((w) => w.op === 'adopt').map((w) => w.okey),
    ...plan.merges.map((m) => m.okey),
    ...plan.parentLinks.map((p) => p.okey),
  ])];
  const missing = (await getAll(mustExist.map(loc))).filter((s) => !s.exists).map((s) => s.id);
  if (missing.length) throw new Error(`plan is stale: ${missing.length} tenant locations are gone (${missing.slice(0, 5).join(', ')}); run the dry run again`);

  // 1. locations, top level first
  for (const batch of batchByLevel(plan.locationWrites, size)) {
    const b = db.batch();
    for (const w of batch) b.set(loc(w.okey), w.data, { merge: true });
    await b.commit();
    stats.locations += batch.length;
    log(`locations ${stats.locations}/${plan.locationWrites.length} (${batch[0].type})`);
    await pause();
  }

  // 3. reference rewrites, grouped per doc so one doc gets one patch
  const byPath = new Map();
  const albumRewrites = [];
  for (const m of plan.merges) {
    for (const rw of m.references) {
      if (rw.kind === 'doc-id') { for (const t of rw.targets) albumRewrites.push({ path: t, rw }); continue; }
      for (const t of rw.targets) {
        if (!byPath.has(t)) byPath.set(t, []);
        byPath.get(t).push(rw);
      }
    }
  }
  const paths = [...byPath.keys()].sort();
  for (const c of chunks(paths, size)) {
    const snaps = await getAll(c.map((p) => db.doc(p)));
    const b = db.batch();
    let n = 0;
    snaps.forEach((s, i) => {
      if (!s.exists) return;
      const patch = rewritePatch(s.data(), byPath.get(c[i]));
      if (!patch) return;
      b.update(db.doc(c[i]), patch);
      n++;
    });
    if (n) await b.commit();
    stats.rewrites += n;
  }

  // 4. album moves: target and archived source in one batch
  for (const { path, rw } of albumRewrites) {
    const [src] = await getAll([db.doc(path)]);
    if (!src.exists) continue;
    const parent = path.split('/').slice(0, -1).join('/');
    const sourceId = path.split('/').pop();
    const targetId = movedAlbumId(sourceId, src.data(), rw.oldKey, rw.newKey);
    const [tgt] = await getAll([db.doc(`${parent}/${targetId}`)]);
    const move = planAlbumMove(sourceId, src.data(), rw, tgt.exists ? tgt.data() : undefined);
    if (!move) continue;
    const b = db.batch();
    b.set(db.doc(`${parent}/${move.targetId}`), move.target, { merge: true });
    b.set(db.doc(path), move.sourcePatch, { merge: true });
    await b.commit();
    stats.albums++;
  }

  // 5. archive the merged duplicates (never delete)
  for (const c of chunks(plan.merges, size)) {
    const b = db.batch();
    for (const m of c) b.set(loc(m.okey), { isArchived: true }, { merge: true });
    await b.commit();
    stats.archived += c.length;
  }

  // 6. SVGs: exactly the tested text, UTF-8, after re-checking hash and safety
  for (const u of plan.uploads) {
    const text = expandSvgEntities(await io.readSvg(u.svgPath)); // the same rewrite the dry run checked
    if (text === null) throw new Error(`${u.svgPath}: entities not accepted`);
    const bytes = svgUploadBytes(text);
    if (sha256(bytes) !== u.sha256) throw new Error(`${u.svgPath}: content differs from the plan`);
    if (!isSafeSvg(text)) throw new Error(`${u.svgPath}: not a safe SVG`);
    await io.upload(u.storagePath, bytes, 'image/svg+xml');
    stats.uploads++;
  }

  // 7. avatar docs (a hand-uploaded picture found now is still left alone)
  for (const c of chunks(plan.avatars, size)) {
    const refs = c.map((a) => db.collection(AVATARS).doc(`location.${a.okey}`));
    const snaps = await getAll(refs);
    const b = db.batch();
    let n = 0;
    c.forEach((a, i) => {
      const cur = snaps[i].exists ? snaps[i].data() : undefined;
      if (cur?.storagePath && !String(cur.storagePath).startsWith('general/')) return;
      b.set(refs[i], { tenants: [SYSTEM_TENANT], isArchived: false, storagePath: a.storagePath }, { merge: true });
      n++;
    });
    if (n) await b.commit();
    stats.avatars += n;
  }

  // 8. parent links of tenant places — AFTER the shared avatar docs: the parentKey write fires onLocationWritten on the
  // tenant doc, which takes its parent's avatar and must find it already written (spec §8.2)
  for (const c of chunks(plan.parentLinks, size)) {
    const b = db.batch();
    for (const p of c) b.update(loc(p.okey), { parentKey: p.parentKey });
    await b.commit();
    stats.parentLinks += c.length;
  }

  // 9. credits.json, merged with what is there
  if (Object.keys(plan.credits).length) {
    const existing = (await io.readCredits()) ?? {};
    await io.writeCredits(mergeCredits(existing, plan.credits));
  }

  // 10. the index asset
  await io.writeIndex(serializeIndex(plan.index.entries));
  log(`done: ${JSON.stringify(stats)}`);
  return stats;
}

/** credits.json after a run: every existing entry kept, the plan's entries added or refreshed; keys sorted. */
export function mergeCredits(existing, add) {
  const all = { ...(existing ?? {}), ...add };
  return Object.fromEntries(Object.keys(all).sort().map((k) => [k, all[k]]));
}

// ---- dry-run guard ------------------------------------------------------------------------------------------------

/**
 * Makes every listed method throw (`[prototype, ['set', 'update', …]]`), so a dry run cannot write by accident.
 * Returns a function that restores the originals.
 */
export function installWriteGuard(targets) {
  const restore = [];
  for (const [proto, methods] of targets) {
    for (const m of methods) {
      if (typeof proto?.[m] !== 'function') continue;
      const orig = proto[m];
      proto[m] = function guarded() { throw new Error(`dry run: ${m}() is a write and is blocked`); };
      restore.push(() => { proto[m] = orig; });
    }
  }
  return () => restore.forEach((r) => r());
}
