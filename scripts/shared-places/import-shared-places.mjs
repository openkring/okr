#!/usr/bin/env node
/**
 * Imports the shared `system` places (spec planning/specs/2026-12-14-system-city-locations-spec.md, 1.229 §6–§8, §11).
 *
 * SAFETY
 *   Dry run by default: downloads the public sources (cached under ~/okr-runs/shared-places/cache/<date>/), reads
 *   Firestore, asks Wikidata / Commons for coats of arms, and writes a PLAN file (default
 *   ~/okr-runs/shared-places/<date>-plan.json, or --plan=<file>; never inside this repository) plus a report next
 *   to it. A dry run writes nothing to Firestore or Storage: the Firestore and Storage write methods are blocked for
 *   the whole run (installWriteGuard); Storage is only listed (general/laender/).
 *   `--write --plan=<file>` applies exactly that plan (import.logic.mjs applyImportPlan): no download, no matching,
 *   no Wikidata. Every write is a merge or a conditional patch on a deterministic target, so re-applying the same plan
 *   after a partial failure is safe (see the IDEMPOTENCY note in import.logic.mjs).
 *
 * Usage
 *   node scripts/shared-places/import-shared-places.mjs                                  # dry run
 *   node scripts/shared-places/import-shared-places.mjs --confirm-proposed               # dry run; geomarker / mountain matches become adopt / merge
 *   node scripts/shared-places/import-shared-places.mjs --update                         # yearly update, dry run
 *   node scripts/shared-places/import-shared-places.mjs --write --plan=~/okr-runs/shared-places/<date>-plan.json --functions-deployed
 *     refused unless app-version/app-version.minVersion >= MIN_CLIENT_VERSION (every app released first) and the plan
 *     is a current-version plan younger than 48 h
 *   node scripts/shared-places/import-shared-places.mjs --retire-gemeinden               # dry run: counts the avatars still under general/gemeinden/
 *   node scripts/shared-places/import-shared-places.mjs --retire-gemeinden --write --functions-deployed   # deletes general/gemeinden/, only when that count is 0
 *
 * Needs application-default credentials (`gcloud auth application-default login`).
 */
import { initializeApp, getApps } from 'firebase-admin/app';
import {
  BulkWriter, CollectionReference, DocumentReference, FieldPath, Firestore, Transaction, WriteBatch, getFirestore,
} from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSharedRows, foldedLocalities, unmatchedTowns, unresolvedLocalities } from './build.logic.mjs';
import {
  BATCH_LIMIT, CREDITS_PATH, GEMEINDEN_PREFIX, INDEX_FILE, LAENDER_DIR, LEVELS, LOCATIONS, AVATARS, PLAN_VERSION,
  alignFreshRows, applyImportPlan, assembleAvatars, avatarWrites, countReferences, finalUpdateRows, gemeindenLeft, indexEntries,
  installWriteGuard, laenderMisses, locationWrites, pickPlaceAvatar, mergesWithTargets, parentLinks, parseArgs, planCounts, referenceSelects,
  BACKFILL_COMMAND, RETIRE_ORDER, planRetireGemeinden, chunks, sha256, storedRows, assertClientsReleased, assertPlanFresh, canonicalOkeys, IMPORT_ORDER,
} from './import.logic.mjs';
import { applyPlan, droppedSharedTags, planAdoptions, planDiff } from './match.logic.mjs';
import {
  parseAdmin1, parseAlternateNames, parseBfsMunicipalities, parseBfsMutations, parseBfsRenumberings, parseCountryInfo,
  parseDestatis, parseGeonamesCities, parseOrtschaften, parseStatistikAustria,
} from './parse.logic.mjs';
import { cacheDir, downloadAll, isoDate } from './sources.mjs';
import { planYearlyUpdate } from './update.logic.mjs';
import { fetchExtmetadata, fetchSvg, queryWikidata } from './wikidata.mjs';
import { acceptLicence, expandSvgEntities, isSafeSvg, svgUploadBytes, wikidataLookup, withWikidata } from './wikidata.logic.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const RUNS = path.join(homedir(), 'okr-runs', 'shared-places');
const WIKIMEDIA_CACHE = path.join(RUNS, 'wikimedia');
const PROJECT_ID = 'bkaiser-org';
const BUCKET = 'bkaiser-org.appspot.com';

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

let args;
try {
  args = parseArgs(process.argv.slice(2), homedir());
} catch (e) {
  fail(e.message);
}
const planPath = path.resolve(args.plan ?? path.join(RUNS, `${isoDate()}${args.update ? '-update' : ''}-plan.json`));
if (planPath === REPO_ROOT || planPath.startsWith(REPO_ROOT + path.sep)) fail(`--plan must lie outside the repository (${REPO_ROOT}).`);

if (!getApps().length) initializeApp({ projectId: PROJECT_ID, storageBucket: BUCKET });
const db = getFirestore();

// ---- sources ------------------------------------------------------------------------------------------------------

function loadSources(files) {
  const read = (f) => readFileSync(f, 'utf8');
  const mutations = read(files.bfsMutations);
  return {
    bfsMunicipalities: parseBfsMunicipalities(read(files.bfsSnapshot)),
    bfsMutations: parseBfsMutations(mutations),
    bfsRenumberings: parseBfsRenumberings(mutations),
    ortschaften: parseOrtschaften(read(files.ortschaften)),
    geonamesCities: parseGeonamesCities(read(files.cities)),
    alternateNames: parseAlternateNames(read(files.alternateNames)),
    admin1: parseAdmin1(read(files.admin1)),
    countryInfo: parseCountryInfo(read(files.countryInfo)),
    destatis: parseDestatis(read(files.destatis)),
    statistikAustria: parseStatistikAustria(read(files.atMunicipalities), read(files.atDistricts)),
  };
}

// ---- Wikidata and Commons (read-only GETs, cached on disk) ---------------------------------------------------------

const readJson = (f, fallback) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : fallback);
const writeJson = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(v)); };

async function wikidataResults(rows, dir) {
  const byProp = new Map();
  for (const r of rows) {
    const l = wikidataLookup(r);
    if (!l) continue;
    if (!byProp.has(l.prop)) byProp.set(l.prop, new Set());
    byProp.get(l.prop).add(String(l.id));
  }
  const out = [];
  for (const [prop, ids] of [...byProp].sort()) {
    const file = path.join(dir, `wikidata-${prop}.json`);
    let cached = readJson(file, null);
    const missing = cached ? [...ids].filter((id) => !cached.asked.includes(id)) : [...ids];
    if (missing.length) {
      console.log(`  Wikidata ${prop}: ${missing.length} ids`);
      const res = await queryWikidata(prop, missing);
      cached = { asked: [...(cached?.asked ?? []), ...missing], results: [...(cached?.results ?? []), ...res] };
      writeJson(file, cached);
    }
    out.push(...cached.results);
  }
  return out;
}

async function extmetadata(titles) {
  const file = path.join(WIKIMEDIA_CACHE, 'extmetadata.json');
  const cached = readJson(file, { asked: [], meta: {} });
  const asked = new Set(cached.asked);
  const missing = [...new Set(titles)].filter((t) => !asked.has(t));
  if (missing.length) {
    console.log(`  Commons licences: ${missing.length} files`);
    const got = await fetchExtmetadata(missing);
    for (const t of missing) cached.asked.push(t);
    for (const [t, m] of got) cached.meta[t] = m;
    writeJson(file, cached);
  }
  return new Map(Object.entries(cached.meta));
}

const svgCachePath = (title) => path.join(WIKIMEDIA_CACHE, 'svg', `${createHash('sha1').update(title).digest('hex')}.svg`);

/** The SVG text of a Commons file, cached; null when it cannot be fetched (recorded, not retried). */
async function cachedSvg(title, failed) {
  const f = svgCachePath(title);
  if (existsSync(f)) return readFileSync(f, 'utf8');
  if (failed[title]) return null;
  try {
    const text = await fetchSvg(title);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, text, 'utf8');
    return text;
  } catch (e) {
    failed[title] = String(e.message ?? e);
    return null;
  }
}

/**
 * Pictures of the rows (spec §8.2): licence-checked, then each picked file downloaded and tested with isSafeSvg; an
 * unusable file is dropped and the pick repeated, so the chain falls back to the next level.
 * @returns {{ picks: Map<string, { qid, file }>, svgs: Map<string, { svgPath, sha256 }>, meta: Map, rejected: object }}
 */
async function resolvePictures(rows, results, laenderFiles, only = undefined) {
  const files = new Set();
  for (const r of results) { if (r.coat) files.add(r.coat); if (r.flag) files.add(r.flag); }
  const meta = await extmetadata([...files]);
  const licenceOk = (f) => { const m = meta.get(f); return !!m && acceptLicence(m).ok; };
  const failedFile = path.join(WIKIMEDIA_CACHE, 'svg-failed.json');
  const failed = readJson(failedFile, {});
  const unsafe = new Set();
  const svgs = new Map();
  const parents = new Map(rows.map((r) => [r.okey, r]));
  const rejected = { licence: [...files].filter((f) => !licenceOk(f)).length, unsafe: 0, fetch: 0 };
  let picks;
  for (let round = 0; round < 20; round++) {
    const pictures = new Map();
    for (const r of results) {
      const keep = (f) => (f && licenceOk(f) && !unsafe.has(f) && !failed[f] ? f : undefined);
      const cur = pictures.get(r.qid) ?? {};
      pictures.set(r.qid, { coat: cur.coat ?? keep(r.coat), flag: cur.flag ?? keep(r.flag) });
    }
    picks = new Map();
    for (const r of rows) {
      if (only && !only.has(r.okey)) continue;
      const p = pickPlaceAvatar(r, pictures, parents, laenderFiles);
      if (p) picks.set(r.okey, p);
    }
    const need = [...new Set([...picks.values()].filter((p) => p.file).map((p) => p.file))].filter((f) => !svgs.has(f)).sort();
    if (!need.length) break;
    console.log(`  SVGs: ${need.length} to check (round ${round + 1})`);
    let i = 0;
    for (const f of need) {
      if (++i % 250 === 0) { console.log(`    ${i}/${need.length}`); writeJson(failedFile, failed); }
      const raw = await cachedSvg(f, failed);
      if (raw === null) { rejected.fetch++; continue; }
      // expand Illustrator entities, then the FULL check on the rewritten text, which is what gets uploaded
      const text = expandSvgEntities(raw);
      if (text === null || !isSafeSvg(text)) { unsafe.add(f); rejected.unsafe++; continue; }
      svgs.set(f, { svgPath: svgCachePath(f), sha256: sha256(svgUploadBytes(text)) });
    }
    writeJson(failedFile, failed);
  }
  return { picks, svgs, meta, rejected };
}

/** Uploads, credits and avatar picks (by final okey) for `rows`. */
async function avatarPlan(rows, results, okeyMap, existingAvatars, laenderFiles, only = undefined) {
  const { picks, svgs, meta, rejected } = await resolvePictures(rows, results, laenderFiles, only);
  const { uploads, credits, perRow, finalPicks } = assembleAvatars(rows, picks, svgs, meta, okeyMap);
  const { writes, skipped } = avatarWrites(finalPicks, existingAvatars);
  return {
    uploads,
    credits,
    avatars: writes,
    handUploaded: skipped,
    perRow,
    rejected,
    gemeinden: gemeindenLeft(existingAvatars, writes),
    laenderMisses: laenderMisses(rows, laenderFiles),
  };
}

// ---- Firestore reads -----------------------------------------------------------------------------------------------

async function readLocations() {
  const snap = await db.collection(LOCATIONS).get();
  return snap.docs.map((d) => ({ ...d.data(), okey: d.id }));
}

/** Every doc that may hold a location key (REFERENCE_FIELDS), with only those fields. Sections: every `sections` collection (top level and mailPages/*). */
async function readReferenceDocs(locations) {
  const out = new Map();
  for (const [collection, fields] of referenceSelects()) {
    if (collection === LOCATIONS) {
      out.set(collection, locations.map((l) => ({ path: `${LOCATIONS}/${l.okey}`, id: l.okey, data: l })));
      continue;
    }
    const base = collection === 'sections' ? db.collectionGroup('sections') : db.collection(collection);
    const snap = await base.select(...fields).get();
    out.set(collection, snap.docs.map((d) => ({ path: d.ref.path, id: d.id, data: d.data() })));
    console.log(`  ${collection}: ${snap.size} docs`);
  }
  return out;
}

/** File names (without .svg) under general/laender/: a read-only listing. */
async function readLaenderFiles() {
  const [files] = await storageBucket().getFiles({ prefix: LAENDER_DIR });
  return new Set(files.map((f) => f.name.slice(LAENDER_DIR.length)).filter((n) => n.endsWith('.svg')).map((n) => n.slice(0, -4)));
}

let bucketCache;
let storageGuarded = false;
/** The default bucket; in a dry run every Storage write method is blocked before it is handed out. */
function storageBucket() {
  if (!bucketCache) {
    bucketCache = getStorage().bucket(BUCKET);
    if (!args.write && !storageGuarded) {
      const file = bucketCache.file('x');
      installWriteGuard([
        [Object.getPrototypeOf(file), ['save', 'delete', 'createWriteStream', 'setMetadata', 'copy', 'move', 'rename', 'makePublic', 'makePrivate', 'createResumableUpload']],
        [Object.getPrototypeOf(bucketCache), ['upload', 'deleteFiles', 'setMetadata', 'makePublic', 'makePrivate', 'combine', 'delete']],
      ]);
      storageGuarded = true;
    }
  }
  return bucketCache;
}

async function readLocationAvatars() {
  const snap = await db.collection(AVATARS)
    .where(FieldPath.documentId(), '>=', 'location.')
    .where(FieldPath.documentId(), '<', 'location.\uf8ff')
    .select('storagePath', 'isArchived')
    .get();
  return new Map(snap.docs.map((d) => [d.id, d.data()]));
}

function committedAliases() {
  const file = path.join(REPO_ROOT, INDEX_FILE);
  if (!existsSync(file)) return new Map();
  return new Map(JSON.parse(readFileSync(file, 'utf8')).map((e) => [e.k, e.a]));
}

// ---- dry run ------------------------------------------------------------------------------------------------------

async function buildImportPlan(sources, rows, results) {
  console.log('Reading Firestore …');
  const locations = await readLocations();
  const shared = locations.filter((l) => (l.tenants ?? []).includes('system'));
  const tenant = locations.filter((l) => !(l.tenants ?? []).includes('system'));
  console.log(`  locations: ${locations.length} (${shared.length} shared, ${tenant.length} tenant)`);
  const refDocs = await readReferenceDocs(locations);
  const refCounts = countReferences(refDocs, tenant.map((t) => t.okey));
  const avatarsNow = await readLocationAvatars();

  const adoption = planAdoptions(tenant, rows, refCounts, shared, { confirmProposed: args.confirmProposed });
  const applied = applyPlan(rows, adoption, shared);
  const diff = planDiff(applied.rows, shared, adoption);
  const merges = mergesWithTargets(adoption, refDocs);
  const tenantByOkey = new Map(tenant.map((t) => [t.okey, t]));
  const droppedTenantData = adoption.entries
    .filter((e) => e.action === 'adopt')
    .map((e) => ({ okey: e.okey, tags: droppedSharedTags(tenantByOkey.get(e.okey)?.tags), notes: tenantByOkey.get(e.okey)?.notes ?? '' }))
    .filter((d) => d.tags || d.notes);

  console.log('Pictures …');
  const av = await avatarPlan(rows, results, applied.okeyMap, avatarsNow, await readLaenderFiles());
  return {
    version: PLAN_VERSION, kind: 'import', createdAt: new Date().toISOString(), projectId: PROJECT_ID, bucket: BUCKET,
    rowCount: rows.length,
    adoption,
    locationWrites: locationWrites(diff, adoption),
    unchanged: diff.unchanged.length,
    parentLinks: parentLinks(adoption),
    merges,
    uploads: av.uploads,
    avatars: av.avatars,
    credits: av.credits,
    index: { file: INDEX_FILE, entries: indexEntries(rows, applied.okeyMap) },
    review: {
      avatarPerRow: av.perRow, handUploaded: av.handUploaded, rejectedPictures: av.rejected, gemeinden: av.gemeinden,
      laenderMisses: av.laenderMisses, droppedTenantData, unmatchedTowns: unmatchedTowns(sources).length, unresolvedLocalities: unresolvedLocalities(sources),
      foldedLocalities: foldedLocalities(sources),
    },
  };
}

async function buildUpdatePlan(sources, freshRows, results) {
  console.log('Reading Firestore …');
  const locations = await readLocations();
  const sharedDocs = locations.filter((l) => (l.tenants ?? []).includes('system'));
  const oldRows = storedRows(sharedDocs, committedAliases());
  const fresh = alignFreshRows(freshRows, sharedDocs);
  const changes = planYearlyUpdate(oldRows, fresh, sources.bfsMutations, sources.bfsRenumberings);
  const final = finalUpdateRows(oldRows, changes);
  const diff = planDiff(final, sharedDocs);
  const avatarsNow = await readLocationAvatars();
  const created = new Set(changes.filter((c) => c.change === 'create').map((c) => c.row.okey));
  console.log('Pictures (created places) …');
  const av = await avatarPlan(final, results, new Map(), avatarsNow, await readLaenderFiles(), created);
  return {
    version: PLAN_VERSION, kind: 'update', createdAt: new Date().toISOString(), projectId: PROJECT_ID, bucket: BUCKET,
    rowCount: final.length,
    adoption: null,
    changes,
    locationWrites: locationWrites(diff, null),
    unchanged: diff.unchanged.length,
    parentLinks: [],
    merges: [],
    uploads: av.uploads,
    avatars: av.avatars,
    credits: av.credits,
    index: { file: INDEX_FILE, entries: indexEntries(final, new Map(), canonicalOkeys(freshRows, sharedDocs)) },
    review: { avatarPerRow: av.perRow, handUploaded: av.handUploaded, rejectedPictures: av.rejected, gemeinden: av.gemeinden, laenderMisses: av.laenderMisses },
  };
}

function report(plan) {
  const L = [];
  const c = planCounts(plan);
  L.push(`Plan ${plan.kind} ${plan.createdAt}: ${plan.rowCount} rows`);
  L.push(`location writes per level: ${LEVELS.map((l) => `${l} ${c.perLevel[l] ?? 0}`).join(', ')}`);
  L.push(`location writes per op: ${JSON.stringify(c.perOp)}; unchanged ${plan.unchanged}`);
  if (plan.adoption) {
    L.push(`tenant places per action: ${JSON.stringify(c.perAction)}; skipped ${JSON.stringify(plan.adoption.skipped)}; confirmProposed ${plan.adoption.confirmProposed}`);
  }
  L.push(`proposals ${c.proposals}, unmatched ${c.unmatched}, parent links ${c.parentLinks}, merges ${c.merges} (${c.rewriteTargets} docs to rewrite)`);
  L.push(`uploads ${c.uploads}, avatar docs ${c.avatars} (${c.avatarsLaender} general/laender), credits ${c.credits}; rejected pictures ${JSON.stringify(plan.review.rejectedPictures)}; countries without a laender file ${c.laenderMisses}`);
  L.push(`index: ${c.indexEntries} entries, ${c.indexBytes} bytes (limit 3 MB)`);
  L.push(`avatars still under general/gemeinden/ after the write: ${plan.review.gemeinden.length}`);
  const entries = plan.adoption?.entries ?? [];
  const section = (title, list, fmt) => {
    L.push('', `## ${title} (${list.length})`);
    for (const x of list) L.push(`  ${fmt(x)}`);
  };
  if (plan.adoption) {
    section('proposals (need --confirm-proposed)', entries.filter((e) => e.action === 'proposal'), (e) => `${e.okey} -> ${e.proposedAction} ${e.sharedOkey} [${e.tenants}] refs ${e.refCount}`);
    section('adopt', entries.filter((e) => e.action === 'adopt'), (e) => `${e.okey} = ${e.rowOkey} ${e.doc.name} (${e.doc.type}) [${e.tenants}] refs ${e.refCount}${e.proposed ? ' PROPOSED' : ''}`);
    section('merge (references per duplicate)', plan.merges, (m) => `${m.okey} -> ${m.into} [${m.tenants}] refs ${m.refCount}: ${m.references.filter((r) => r.targets.length).map((r) => `${r.collection}.${r.field} ${r.targets.length}`).join(', ') || 'none'}`);
    section('parent-only', entries.filter((e) => e.action === 'parent-only'), (e) => `${e.okey} -> parent ${e.parentKey}`);
    section('unmatched tenant places (leave)', entries.filter((e) => e.action === 'leave'), (e) => `${e.okey} ${e.reason}`);
    section('folded locality spellings (kept <- alias)', plan.review.foldedLocalities ?? [], (f) => `${f.kept} <- ${f.folded}`);
    section('adopted docs that lose tags / notes (§7.3; @tag.weather is kept)', plan.review.droppedTenantData, (d) => `${d.okey} tags «${d.tags}» notes «${String(d.notes).slice(0, 60)}»`);
    L.push('', `unmatched DE/AT towns: ${plan.review.unmatchedTowns}; unresolved localities: ${plan.review.unresolvedLocalities.length}`);
  } else {
    section('yearly changes', plan.changes, (x) => `${x.change} ${x.okey ?? x.row?.okey} ${x.name ?? x.parentKey ?? x.bfsNr ?? x.row?.name ?? ''}`);
  }
  section('updates of shared docs', plan.locationWrites.filter((w) => w.op === 'update'), (w) => `${w.okey}: ${w.changes.join(', ')}`);
  section('countries without a general/laender/ file (Wikidata flag)', plan.review.laenderMisses ?? [], (m) => `${m.okey} ${m.iso} ${m.name}`);
  section('hand-uploaded avatars kept', plan.review.handUploaded, (h) => `${h.okey} ${h.storagePath}`);
  section('avatars still under general/gemeinden/', plan.review.gemeinden, (g) => `${g.id} ${g.storagePath}`);
  section('avatar source and licence per row', plan.review.avatarPerRow, (a) => `${a.okey} ${a.qid} «${a.file}» ${a.licence} — ${a.author}`);
  return { text: L.join('\n'), counts: c };
}

function installFirestoreWriteGuard() {
  installWriteGuard([
    [WriteBatch.prototype, ['set', 'update', 'create', 'delete', 'commit']],
    [DocumentReference.prototype, ['set', 'update', 'create', 'delete']],
    [CollectionReference.prototype, ['add']],
    [Firestore.prototype, ['batch', 'bulkWriter', 'runTransaction', 'recursiveDelete']],
    [Transaction.prototype, ['set', 'update', 'create', 'delete']],
    [BulkWriter.prototype, ['set', 'update', 'create', 'delete']],
  ]);
}

async function dryRun() {
  // nothing below may write to Firestore; Storage is never opened in a dry run
  installFirestoreWriteGuard();
  const dir = cacheDir();
  console.log(`Sources → ${dir}`);
  const sources = loadSources(await downloadAll(dir));
  let rows = buildSharedRows(sources);
  console.log(`  ${rows.length} rows`);
  console.log('Wikidata …');
  const results = await wikidataResults(rows, dir);
  rows = withWikidata(rows, results);

  const plan = args.update ? await buildUpdatePlan(sources, rows, results) : await buildImportPlan(sources, rows, results);
  mkdirSync(path.dirname(planPath), { recursive: true });
  writeFileSync(planPath, JSON.stringify(plan));
  const { text } = report(plan);
  const reportPath = planPath.replace(/\.json$/, '') + '-report.txt';
  writeFileSync(reportPath, text + '\n');
  console.log(`\n${text.split('\n').slice(0, 12).join('\n')}`);
  console.log(`\nreport: ${reportPath}\nplan:   ${planPath}\nReview both, then (order: ${IMPORT_ORDER}): node scripts/shared-places/import-shared-places.mjs --write --plan=${planPath} --functions-deployed`);
}

// ---- write --------------------------------------------------------------------------------------------------------

async function write() {
  const bucket = storageBucket();
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  if (plan.projectId !== PROJECT_ID) fail(`plan is for ${plan.projectId}, not ${PROJECT_ID}`);
  assertPlanFresh(plan); // also refuses a missing or unreadable createdAt
  assertClientsReleased((await db.doc('app-version/app-version').get()).data()); // C1: no client may still load the shared places in bulk
  console.log(`Applying ${plan.kind} plan from ${plan.createdAt} (${plan.locationWrites.length} location writes) …`);
  const stats = await applyImportPlan(plan, {
    db,
    readSvg: (p) => readFileSync(p, 'utf8'),
    upload: (storagePath, bytes, contentType) => bucket.file(storagePath).save(bytes, { contentType, resumable: false, metadata: { cacheControl: 'public, max-age=86400' } }),
    readCredits: async () => {
      const f = bucket.file(CREDITS_PATH);
      const [exists] = await f.exists();
      return exists ? JSON.parse((await f.download())[0].toString('utf8')) : null;
    },
    writeCredits: (obj) => bucket.file(CREDITS_PATH).save(JSON.stringify(obj, null, 1), { contentType: 'application/json', resumable: false }),
    writeIndex: (text) => writeFileSync(path.join(REPO_ROOT, INDEX_FILE), text),
    log: (m) => console.log(`  ${m}`),
    pause: () => new Promise((r) => setTimeout(r, 1000)), // spreads the onLocationWritten trigger load (spec §10)
  });
  console.log(`\nWritten: ${JSON.stringify(stats)}\nCommit ${INDEX_FILE} and release the apps.`);
}

// ---- retire the alpenfahnen ---------------------------------------------------------------------------------------

async function retireGemeinden() {
  if (!args.write) installFirestoreWriteGuard(); // a dry run reads only
  const snap = await db.collection(AVATARS).where('__name__', '>=', 'location.').where('__name__', '<', 'location.\uf8ff').get();
  const locSnap = await db.collection(LOCATIONS).select('tenants', 'type', 'name').get();
  const locations = new Map(locSnap.docs.map((d) => [d.id, d.data()]));
  const decision = planRetireGemeinden(snap.docs.map((d) => [d.id, d.data()]), locations, args.write);
  const label = (g) => `  ${g.kind.padEnd(6)} ${g.id} ${g.storagePath}${g.name ? `  (${g.name})` : ''}`;
  console.log(`${snap.size} location avatars read; under ${GEMEINDEN_PREFIX}: ${decision.orphans.length} orphan, ${decision.blocking.length} blocking`);
  for (const g of [...decision.orphans, ...decision.blocking]) console.log(label(g));
  if (decision.deleteOrphans) {
    for (const c of chunks(decision.orphans, BATCH_LIMIT)) {
      const b = db.batch();
      for (const o of c) b.delete(db.collection(AVATARS).doc(o.id)); // avatar docs only, never a location
      await b.commit();
    }
    console.log(`Deleted ${decision.orphans.length} orphan avatar docs.`);
  } else if (decision.orphans.length) {
    console.log(`Orphans (no location doc) do not block; --write would delete these ${decision.orphans.length} avatar docs first.`);
  }
  if (decision.action === 'refuse') {
    const tenant = decision.blocking.filter((g) => g.kind === 'tenant').length;
    const shared = decision.blocking.filter((g) => g.kind === 'shared').length;
    if (tenant) console.error(`${tenant} tenant avatars: run the backfill (dry run, then --write): ${BACKFILL_COMMAND}`);
    if (shared) console.error(`${shared} shared-place avatars (okey and name above): handle by hand, e.g. rerun the import --write --plan=<file>.`);
    fail(`${decision.blocking.length} avatars still point into ${GEMEINDEN_PREFIX}; files not deleted. Order: ${RETIRE_ORDER}`);
  }
  const bucket = storageBucket(); // without --write every Storage write method is blocked
  const [files] = await bucket.getFiles({ prefix: GEMEINDEN_PREFIX });
  if (decision.action === 'dry-run') {
    console.log(`DRY RUN: would delete ${files.length} files under ${GEMEINDEN_PREFIX}. Nothing deleted; add --write --functions-deployed to delete them.`);
    return;
  }
  await bucket.deleteFiles({ prefix: GEMEINDEN_PREFIX, force: true });
  console.log(`Deleted ${files.length} files under ${GEMEINDEN_PREFIX}.`);
}

try {
  if (args.retireGemeinden) await retireGemeinden();
  else if (args.write) await write();
  else await dryRun();
} catch (e) {
  fail(e.stack ?? e.message);
}
