// Matches the places tenants already created against the shared rows and plans what happens to them
// (spec 2026-12-14-system-city-locations §7): adopt, merge, link to a parent only, or leave. Also the diff against shared
// docs that were written by an earlier run. Pure functions: no I/O, no Firestore, no network. Task 14 does the I/O.
//
// Inputs are plain objects shaped like Firestore docs (LocationModel: okey, name, type, tenants[], properties, parentKey,
// latitude, longitude, isArchived, tags, notes). `properties` is {key,value}[] (a plain object is read as well); a value
// may be a string or a number (legacy `bfsNr`).

import { fold } from './build.logic.mjs';

/** A tenant place and a shared place are the same when they lie within this distance (spec §7.1). */
export const MATCH_RADIUS_KM = 15;
export const SYSTEM_TENANT = 'system';

/**
 * @typedef {import('./build.logic.mjs').SharedRow} SharedRow
 * @typedef {{ okey: string, name?: string, type?: string, tenants?: string[], properties?: ({ key: string, value: unknown }[]|Record<string, unknown>),
 *   parentKey?: string, latitude?: number, longitude?: number, isArchived?: boolean, tags?: string, notes?: string }} LocationDoc
 * @typedef {{ action: 'adopt'|'merge'|'parent-only'|'leave', sharedOkey?: string, parentKey?: string }} Match
 * @typedef {{ collection: string, field: string, kind: 'string'|'string-list'|'avatar-list'|'doc-id', dedupe?: boolean, where?: object, rule?: string, oldKey: string, newKey: string, tenants: string[], note?: string }} ReferenceRewrite
 * @typedef {{ action: 'proposal', proposedAction: 'adopt'|'merge', okey: string, sharedOkey: string, tenants: string[], refCount: number }
 *   | { action: 'adopt', rowOkey: string, okey: string, tenants: string[], refCount: number, doc: object }
 *   | { action: 'merge', rowOkey: string, okey: string, into: string, tenants: string[], refCount: number, references: ReferenceRewrite[] }
 *   | { action: 'parent-only', okey: string, parentKey: string, tenants: string[] }
 *   | { action: 'leave', okey: string, reason?: string }} PlanEntry
 */

// ---- every place a location key is stored ---------------------------------------------------------------------------

/**
 * Where a location okey is stored in Firestore (grepped from libs/shared/models, 2026-12-14). `path` is relative to the
 * document; `[]` marks a list; `avatar-list` entries are AvatarInfo and only those with modelType 'location' count. A merge
 * rewrites every one of them from the duplicate's okey to the adopted okey, inside the duplicate's tenants only.
 * A `prefix` field stores the key as `<prefix><okey>` (e.g. `location.<okey>`): its rewrite carries the prefixed keys.
 * `count: false` keeps a field out of the reference count (it repeats a place another field already counts).
 * @type {{ collection: string, path: string, kind: 'string'|'string-list'|'avatar-list'|'doc-id', prefix?: string, count?: boolean, where?: object, rule?: string, note?: string }[]}
 */
export const REFERENCE_FIELDS = [
  { collection: 'diaries', path: 'locations', kind: 'avatar-list' },
  {
    collection: 'diaries', path: 'albumKeys', kind: 'string-list', prefix: 'location.', count: false,
    note: 'album membership, values location.<key> (diary-album.util); not counted: diaries.locations holds the same place',
  },
  { collection: 'trips', path: 'locations', kind: 'avatar-list' },
  { collection: 'calevents', path: 'locations', kind: 'avatar-list' },
  { collection: 'meetings', path: 'locations', kind: 'avatar-list' }, // not in the brief's list
  { collection: 'pages', path: 'locationKey', kind: 'string' },
  { collection: 'sections', path: 'properties.locationKey', kind: 'string', note: 'weather, departures, energy' },
  { collection: 'sections', path: 'properties.locationKeys', kind: 'string-list', note: 'map pins, weather map' },
  { collection: 'sections', path: 'properties.centerLocationKey', kind: 'string', note: 'map' },
  { collection: 'sections', path: 'properties.favoriteLocationKeys', kind: 'string-list', note: 'connections' },
  { collection: 'sections', path: 'properties.destinationKey', kind: 'string', note: 'connections; not in the brief' },
  { collection: 'sections', path: 'properties.sourceKey', kind: 'string', note: 'connections; not in the brief' },
  { collection: 'sections', path: 'properties.zoom.locationKey', kind: 'string', note: 'hero zoom; not in the brief' },
  { collection: 'sections', path: 'properties.compareKeys', kind: 'string-list', note: 'energy' },
  { collection: 'docs', path: 'locationKey', kind: 'string' },
  { collection: 'prospects', path: 'locationKey', kind: 'string' },
  { collection: 'addresses', path: 'locationKey', kind: 'string' },
  { collection: 'locations', path: 'parentKey', kind: 'string', note: 'tenant places below the merged doc' },
  {
    collection: 'diaryAlbums', path: 'ref.key', kind: 'doc-id', where: { kind: 'location' }, // not in the brief; `kind` is the album's own field (AvatarInfo has none)
    rule: 'the album id (tenant__author__location__<key>) embeds the key: move the doc to the new id; when that id already exists, combine the two albums',
    note: 'only albums of kind "location"',
  },
];

/** The rewrites a merge needs, as data. List rewrites carry `dedupe: true`: a list that already holds the new key gets one entry. */
export function referenceRewrites(oldKey, newKey, tenants) {
  return REFERENCE_FIELDS.map((f) => ({
    collection: f.collection, field: f.path, kind: f.kind, oldKey: `${f.prefix ?? ''}${oldKey}`, newKey: `${f.prefix ?? ''}${newKey}`, tenants: [...tenants],
    ...(f.kind === 'string-list' || f.kind === 'avatar-list' ? { dedupe: true } : {}),
    ...(f.where ? { where: f.where } : {}), ...(f.rule ? { rule: f.rule } : {}), ...(f.note ? { note: f.note } : {}),
  }));
}

// ---- text and distance ------------------------------------------------------------------------------------------------

/**
 * Port of `normalizePlaceText` (libs/geo/location/util/src/lib/place-index.util.ts): lower case, diacritics folded,
 * «ue» -> «u», «(ZH)» removed, punctuation -> space. match.test.mjs pins a few strings. «b.» is NOT folded into «bei».
 */
export function normalizePlaceText(s) {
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
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ue/g, 'u')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Great-circle distance in km. */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

const hasPoint = (o) => Number.isFinite(o?.latitude) && Number.isFinite(o?.longitude) && !(o.latitude === 0 && o.longitude === 0);

/** The names a tenant place may be called after: «Zurich, Switzerland» -> zurich; «Winterthur ZH» -> winterthur. */
export function candidateNames(name) {
  const raw = String(name ?? '').trim();
  const first = raw.split(',')[0].trim();
  const list = [raw, first, first.replace(/\s+[A-Z]{2}$/, ''), first.replace(/\s*\([^)]*\)\s*$/, '')].map(normalizePlaceText);
  return [...new Set(list.filter(Boolean))];
}

// ---- properties -------------------------------------------------------------------------------------------------------

/** A property value as a trimmed string ('' when absent); `properties` is {key,value}[] or a plain object. */
export function propOf(doc, key) {
  const p = doc?.properties;
  let v;
  if (Array.isArray(p)) v = p.find((x) => x?.key === key)?.value;
  else if (p && typeof p === 'object') v = p[key];
  return v === undefined || v === null ? '' : String(v).trim();
}

/** Register ids in lookup order. A bfsNr of 7001-7011 is a Liechtenstein municipality (stored as `liNr` in the rows). */
const ID_KEYS = ['bfsNr', 'liNr', 'ags', 'gkz', 'geonameid'];
function idKeys(doc) {
  const out = [];
  for (const k of ID_KEYS) {
    const v = propOf(doc, k);
    if (!v) continue;
    const norm = /^\d+$/.test(v) && k !== 'ags' && k !== 'gkz' ? String(Number(v)) : v;
    out.push(`${k}:${norm}`);
    if (k === 'bfsNr' && /^\d+$/.test(v) && Number(norm) >= 7001 && Number(norm) <= 7011) out.push(`liNr:${norm}`);
  }
  return out;
}

// ---- the index of shared rows -----------------------------------------------------------------------------------------

/**
 * @param {SharedRow[]} rows
 * @returns the lookups matchTenantPlace needs (the `rowsByIndex` of the brief)
 */
export function buildRowIndex(rows) {
  const byOkey = new Map();
  const cityById = new Map(); // 'bfsNr:261' -> city rows
  const localitiesByParent = new Map(); // parent okey -> locality rows
  const localitiesByBfs = new Map(); // former bfsNr -> locality rows
  const byName = new Map(); // normalised name or alias -> city/locality rows
  const rowNames = new Map(); // okey -> Set of normalised names
  const cities = [];
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const r of rows) {
    byOkey.set(r.okey, r);
    if (r.type !== 'city' && r.type !== 'locality') continue;
    const names = new Set([r.name, ...(r.aliases ?? [])].map(normalizePlaceText).filter(Boolean));
    rowNames.set(r.okey, names);
    for (const n of names) push(byName, n, r);
    if (r.type === 'city') {
      for (const k of idKeys(r)) push(cityById, k, r);
      if (hasPoint(r)) cities.push(r);
    } else {
      push(localitiesByParent, r.parentKey, r);
      const old = propOf(r, 'bfsNr');
      if (/^\d+$/.test(old)) push(localitiesByBfs, String(Number(old)), r);
    }
  }
  return { byOkey, cityById, localitiesByParent, localitiesByBfs, byName, rowNames, cities };
}

// ---- 7.1 matching -----------------------------------------------------------------------------------------------------

const leave = (reason) => ({ action: 'leave', reason });
/** Types that may be the same place as a shared one (steps 1-2), but only as a proposal a human confirms. */
const PROPOSED_TYPES = new Set(['geomarker', 'mountain']);

/**
 * Which shared place a tenant location is (spec §7.1).
 *  - `adopt`: the same place; `sharedOkey` is the row's okey. By register id and name (municipality, or a locality of it),
 *    or without a usable id by name within 15 km.
 *  - `parent-only`: a tenant place that lies in a shared place (a register id points there, or it is the nearest city within
 *    15 km); `parentKey` is that row's okey. The doc keeps its tenants.
 *  - `leave` (with a `reason`): archived, an address, or nothing close. For `geomarker` and `mountain` an adopt is `proposed: true`.
 * @param {LocationDoc} loc
 * @param {ReturnType<typeof buildRowIndex>} idx
 * @returns {Match}
 */
export function matchTenantPlace(loc, idx) {
  if (loc.isArchived) return leave('archived');
  if (loc.type === 'address') return leave('address');
  const proposed = PROPOSED_TYPES.has(loc.type);
  const canAdopt = loc.type === 'city' || proposed;
  const adopt = (sharedOkey) => ({ action: 'adopt', sharedOkey, ...(proposed ? { proposed: true } : {}) });
  const names = candidateNames(loc.name);
  const nameHits = (row) => (idx.rowNames.get(row.okey) ?? new Set()).size > 0 && names.some((n) => idx.rowNames.get(row.okey).has(n));

  // 1. a register id plus the name
  const idRows = [];
  for (const k of idKeys(loc)) for (const r of idx.cityById.get(k) ?? []) if (!idRows.includes(r)) idRows.push(r);
  if (canAdopt) for (const r of idRows) if (nameHits(r)) return adopt(r.okey);
  // a locality of the municipality the id points to, or of the former municipality (Fidaz in Flims)
  const localities = [];
  for (const r of idRows) localities.push(...(idx.localitiesByParent.get(r.okey) ?? []));
  const bfs = propOf(loc, 'bfsNr');
  if (/^\d+$/.test(bfs)) localities.push(...(idx.localitiesByBfs.get(String(Number(bfs))) ?? []));
  const loc1 = localities.filter(nameHits).sort((a, b) => a.okey.localeCompare(b.okey))[0];
  if (canAdopt && loc1) return adopt(loc1.okey);

  // 2. no id hit: the name within 15 km
  if (canAdopt && hasPoint(loc)) {
    const near = new Map();
    for (const n of names) for (const r of idx.byName.get(n) ?? []) {
      if (!hasPoint(r)) continue;
      const d = haversineKm(loc.latitude, loc.longitude, r.latitude, r.longitude);
      if (d <= MATCH_RADIUS_KM) near.set(r.okey, { r, d });
    }
    const best = [...near.values()].sort((a, b) => a.d - b.d || a.r.okey.localeCompare(b.r.okey))[0];
    if (best) return adopt(best.r.okey);
  }

  // 3. the tenant place stays; link it to the shared place it lies in
  if (idRows.length) return { action: 'parent-only', parentKey: idRows[0].okey };
  if (hasPoint(loc)) {
    let best;
    for (const r of idx.cities) {
      const d = haversineKm(loc.latitude, loc.longitude, r.latitude, r.longitude);
      if (d <= MATCH_RADIUS_KM && (!best || d < best.d || (d === best.d && r.okey < best.r.okey))) best = { r, d };
    }
    if (best) return { action: 'parent-only', parentKey: best.r.okey };
  }
  return leave('no-match');
}

// ---- shared docs that exist already -----------------------------------------------------------------------------------

const localityKey = (parentKey, name) => `${parentKey}|${fold(name ?? '')}`;

/**
 * Which row is already written as which shared doc: Map<row okey, existing doc okey>. A row is recognised by its okey,
 * else (after an adoption the shared doc keeps the TENANT okey) by its register id, for localities by name under the
 * resolved parent. This is what stops a re-run from creating the row's original okey a second time (spec §6.1).
 * @param {SharedRow[]} rows
 * @param {LocationDoc[]} existingShared
 * @returns {Map<string, string>}
 */
export function resolveExisting(rows, existingShared) {
  const map = new Map();
  if (!existingShared.length) return map;
  const docs = new Map(existingShared.map((d) => [d.okey, d]));
  const claimed = new Set();
  const claim = (row, doc) => { map.set(row.okey, doc.okey); claimed.add(doc.okey); };
  for (const r of rows) if (docs.has(r.okey)) claim(r, docs.get(r.okey));

  const cityDocsById = new Map();
  const localityDocs = new Map();
  for (const d of existingShared) {
    if (claimed.has(d.okey)) continue;
    if (d.type === 'city') for (const k of idKeys(d)) { if (!cityDocsById.has(k)) cityDocsById.set(k, []); cityDocsById.get(k).push(d); }
    if (d.type === 'locality') localityDocs.set(localityKey(d.parentKey, d.name), d);
  }
  for (const r of rows) {
    if (r.type !== 'city' || map.has(r.okey)) continue;
    for (const k of idKeys(r)) {
      const doc = (cityDocsById.get(k) ?? []).find((d) => !claimed.has(d.okey));
      if (doc) { claim(r, doc); break; }
    }
  }
  for (const r of rows) {
    if (r.type !== 'locality' || map.has(r.okey)) continue;
    const doc = localityDocs.get(localityKey(map.get(r.parentKey) ?? r.parentKey, r.name));
    if (doc && !claimed.has(doc.okey)) claim(r, doc);
  }
  return map;
}

// ---- 7.2 / 7.4 the plan -----------------------------------------------------------------------------------------------

const isShared = (d) => (d.tenants ?? []).includes(SYSTEM_TENANT);

/**
 * What to do with every tenant place that matches a shared row (spec §7.2–§7.4). Per shared row the tenant doc with the
 * most references is adopted (it keeps its okey), the others are merged into it. When the row is already written as a shared
 * doc (`existingShared`), every matching tenant doc merges into that one. Tenant docs that are archived or shared are ignored.
 * Entries are sorted: adopt, merge, parent-only, leave, each by okey.
 * @param {LocationDoc[]} tenantLocations
 * @param {SharedRow[]} rows
 * @param {Map<string, number>} refCounts  references per tenant doc okey (missing = 0)
 * @param {LocationDoc[]} [existingShared]  shared docs written by an earlier run
 * Proposed matches (geomarker, mountain) are only listed as `{ action: 'proposal', proposedAction, sharedOkey, okey }` unless
 * `confirmProposed` is set: they are taken out BEFORE grouping, so no other entry resolves through them. With
 * `confirmProposed` they behave as confirmed ones and carry `proposed: true`.
 * @param {{ confirmProposed?: boolean }} [options]
 * @returns {{ entries: PlanEntry[], skipped: { archived: number, shared: number }, confirmProposed: boolean }}
 */
export function planAdoptions(tenantLocations, rows, refCounts, existingShared = [], { confirmProposed = false } = {}) {
  const idx = buildRowIndex(rows);
  const existing = resolveExisting(rows, existingShared);
  const refs = (okey) => refCounts?.get(okey) ?? 0;
  const groups = new Map(); // row okey -> tenant docs
  const parents = [];
  const leaves = [];
  const proposedOkeys = new Set(); // tenant docs that match only as a proposal (geomarker, mountain), confirmed by the caller
  const proposals = []; // unconfirmed ones: listed, never applied
  const skipped = { archived: 0, shared: 0 };
  for (const t of tenantLocations) {
    if (t.isArchived) { skipped.archived++; continue; }
    if (isShared(t)) { skipped.shared++; continue; }
    const m = matchTenantPlace(t, idx);
    if (m.proposed && !confirmProposed) { proposals.push({ t, sharedOkey: m.sharedOkey }); continue; }
    if (m.proposed) proposedOkeys.add(t.okey);
    if (m.action === 'adopt') {
      if (!groups.has(m.sharedOkey)) groups.set(m.sharedOkey, []);
      groups.get(m.sharedOkey).push(t);
    } else if (m.action === 'parent-only') parents.push({ t, parentRow: m.parentKey });
    else leaves.push({ action: 'leave', okey: t.okey, reason: m.reason ?? 'no-match' });
  }

  const adopted = new Map(); // row okey -> final okey
  const picks = []; // { rowOkey, winner?, losers, into }
  const entries = [];
  for (const [rowOkey, docs] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const E = existing.get(rowOkey);
    // a confirmed match outranks a proposal; among equals the most references win
    const ordered = [...docs].sort((a, b) => Number(proposedOkeys.has(a.okey)) - Number(proposedOkeys.has(b.okey)) || refs(b.okey) - refs(a.okey) || Number(b.okey === rowOkey) - Number(a.okey === rowOkey) || a.okey.localeCompare(b.okey));
    // a tenant okey that is another row's okey cannot be adopted; the doc is left alone
    const ok = [];
    for (const d of ordered) {
      if (idx.byOkey.has(d.okey) && d.okey !== rowOkey) entries.push({ action: 'leave', okey: d.okey, reason: 'okey-is-another-row' });
      else ok.push(d);
    }
    if (E) {
      adopted.set(rowOkey, E);
      for (const d of ok) if (d.okey !== E) picks.push({ rowOkey, merge: d, into: E });
    } else if (ok.length) {
      const [winner, ...rest] = ok;
      adopted.set(rowOkey, winner.okey);
      picks.push({ rowOkey, adopt: winner });
      for (const d of rest) picks.push({ rowOkey, merge: d, into: winner.okey });
    }
  }

  const final = (okey) => adopted.get(okey) ?? existing.get(okey) ?? okey;
  const byOkey = new Map(rows.map((r) => [r.okey, r]));
  for (const p of picks) {
    if (p.adopt) {
      const r = byOkey.get(p.rowOkey);
      entries.push({
        action: 'adopt', rowOkey: p.rowOkey, okey: p.adopt.okey, tenants: [...(p.adopt.tenants ?? [])], refCount: refs(p.adopt.okey),
        ...(proposedOkeys.has(p.adopt.okey) ? { proposed: true } : {}),
        // the weather tag of any tenant doc of this place survives (C2), whichever doc is adopted
        doc: sharedDoc({ ...r, okey: p.adopt.okey, parentKey: final(r.parentKey), tags: keptSharedTags(...(groups.get(p.rowOkey) ?? []).map((d) => d.tags)) }),
      });
    } else {
      entries.push({
        action: 'merge', rowOkey: p.rowOkey, okey: p.merge.okey, into: p.into, tenants: [...(p.merge.tenants ?? [])], refCount: refs(p.merge.okey),
        ...(proposedOkeys.has(p.merge.okey) ? { proposed: true } : {}),
        references: referenceRewrites(p.merge.okey, p.into, p.merge.tenants ?? []),
      });
    }
  }
  for (const { t, parentRow } of parents) {
    const parentKey = final(parentRow);
    if (t.parentKey !== parentKey) entries.push({ action: 'parent-only', okey: t.okey, parentKey, tenants: [...(t.tenants ?? [])] });
  }
  entries.push(...leaves);
  for (const { t, sharedOkey } of proposals) {
    const taken = existing.has(sharedOkey) || (groups.get(sharedOkey) ?? []).length > 0;
    entries.push({ action: 'proposal', proposedAction: taken ? 'merge' : 'adopt', okey: t.okey, sharedOkey, tenants: [...(t.tenants ?? [])], refCount: refs(t.okey) });
  }
  const rank = { adopt: 0, merge: 1, 'parent-only': 2, proposal: 3, leave: 4 };
  entries.sort((a, b) => rank[a.action] - rank[b.action] || a.okey.localeCompare(b.okey));
  // `skipped`: the docs not looked at (archived, already shared), counted and not listed one by one
  return { entries, skipped, confirmProposed };
}

/**
 * Tags a shared doc keeps from the tenant doc it adopts (1.229 final review C2): `@tag.weather` drives the hourly
 * forecast job (apps/functions/src/weather), which reads shared places by exactly this tag. Every other tag is dropped.
 */
export const KEPT_SHARED_TAGS = ['@tag.weather'];
const tagList = (tags) => String(tags ?? '').split(',').map((t) => t.trim()).filter(Boolean);
/** The comma-separated tags of a shared doc: only KEPT_SHARED_TAGS, in that order, '' when none. */
export const keptSharedTags = (...tags) => KEPT_SHARED_TAGS.filter((k) => tags.some((t) => tagList(t).includes(k))).join(',');
/** The tags of a tenant doc that adoption drops (for the report). */
export const droppedSharedTags = (tags) => tagList(tags).filter((t) => !KEPT_SHARED_TAGS.includes(t)).join(', ');

/** The shared doc of a row: official values, `tenants ['system']`, no notes, only KEPT_SHARED_TAGS of `row.tags` (spec §7.3). */
export function sharedDoc(row) {
  return {
    okey: row.okey, tenants: [SYSTEM_TENANT], isArchived: false, type: row.type, parentKey: row.parentKey, name: row.name,
    address: row.address ?? '', latitude: row.latitude, longitude: row.longitude, seaLevel: row.seaLevel,
    index: row.index ?? '', properties: (row.properties ?? []).map((p) => ({ key: p.key, value: String(p.value) })),
    tags: keptSharedTags(row.tags), notes: '',
  };
}

/** Defence in depth: an entry with `proposed: true` is only valid in a plan built with `confirmProposed`. */
function assertConfirmed(plan) {
  const entries = Array.isArray(plan) ? plan : plan?.entries ?? [];
  const confirmed = !Array.isArray(plan) && plan?.confirmProposed === true;
  const bad = entries.find((e) => e.proposed === true);
  if (bad && !confirmed) throw new Error(`proposed entry ${bad.okey} applied without confirmProposed`);
}

/**
 * The rows with their final okeys: an adopted row takes the tenant okey, a row already written as a shared doc takes that
 * doc's okey, and every `parentKey` follows. Rows adopted by this plan are returned in `adopted` (their doc is in the plan
 * entry) and left out of `rows`, which is what planDiff is for.
 * @param {SharedRow[]} rows
 * @param {PlanEntry[]|{ entries: PlanEntry[], confirmProposed?: boolean }} plan  the planAdoptions result (or its entries)
 * @param {LocationDoc[]} [existingShared]
 * @returns {{ rows: SharedRow[], adopted: string[], okeyMap: Map<string, string> }}
 */
export function applyPlan(rows, plan, existingShared = []) {
  assertConfirmed(plan);
  const okeyMap = resolveExisting(rows, existingShared);
  const adopted = [];
  for (const e of Array.isArray(plan) ? plan : plan.entries) if (e.action === 'adopt') { okeyMap.set(e.rowOkey, e.okey); adopted.push(e.okey); }
  const out = rows
    .map((r) => ({ ...r, okey: okeyMap.get(r.okey) ?? r.okey, parentKey: okeyMap.get(r.parentKey) ?? r.parentKey }))
    .filter((r) => !adopted.includes(r.okey));
  return { rows: out, adopted, okeyMap };
}

// ---- diff against the written shared docs -----------------------------------------------------------------------------

const num = (n) => Math.round((Number.isFinite(n) ? n : 0) * 1e6) / 1e6;
const propMap = (list) => JSON.stringify(Object.entries(Object.fromEntries((Array.isArray(list) ? list : []).map((p) => [p.key, String(p.value)]))).sort());

/** The fields that differ between a row and its written shared doc. */
function changedFields(row, doc) {
  const out = [];
  const eq = (field, a, b) => { if (a !== b) out.push(field); };
  eq('type', row.type, doc.type);
  eq('parentKey', row.parentKey, doc.parentKey);
  eq('name', row.name, doc.name);
  eq('address', row.address ?? '', doc.address ?? '');
  eq('latitude', num(row.latitude), num(doc.latitude));
  eq('longitude', num(row.longitude), num(doc.longitude));
  eq('seaLevel', num(row.seaLevel), num(doc.seaLevel));
  eq('index', row.index ?? '', doc.index ?? '');
  eq('properties', propMap(row.properties), propMap(doc.properties));
  eq('tenants', JSON.stringify(doc.tenants ?? []), JSON.stringify([SYSTEM_TENANT]));
  eq('tags', keptSharedTags(doc.tags), doc.tags ?? '');
  eq('notes', '', doc.notes ?? '');
  eq('isArchived', false, Boolean(doc.isArchived));
  return out;
}

/**
 * Creates, updates and unchanged rows against the shared docs that exist. A row is matched to its doc by okey, else by its
 * register id (an adopted doc keeps the tenant okey), and the row is written under that doc's okey with its parent mapped.
 * @param {SharedRow[]} rows
 * @param {LocationDoc[]} existingSharedDocs
 * @param {PlanEntry[]|{ entries: PlanEntry[], confirmProposed?: boolean }} [plan]  when given, checked for unconfirmed proposals
 * @returns {{ creates: SharedRow[], updates: { okey: string, row: SharedRow, changes: string[] }[], unchanged: string[] }}
 */
export function planDiff(rows, existingSharedDocs, plan = undefined) {
  if (plan) assertConfirmed(plan);
  const docs = new Map(existingSharedDocs.map((d) => [d.okey, d]));
  const okeyMap = resolveExisting(rows, existingSharedDocs);
  const creates = [];
  const updates = [];
  const unchanged = [];
  for (const r of rows) {
    const row = { ...r, okey: okeyMap.get(r.okey) ?? r.okey, parentKey: okeyMap.get(r.parentKey) ?? r.parentKey };
    const doc = docs.get(row.okey);
    if (!doc) { creates.push(row); continue; }
    row.tags = doc.tags; // an update keeps the doc's KEPT_SHARED_TAGS (sharedDoc drops the rest)
    const changes = changedFields(row, doc);
    if (changes.length) updates.push({ okey: row.okey, row, changes });
    else unchanged.push(row.okey);
  }
  return { creates, updates, unchanged };
}
