import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BATCH_LIMIT, alignFreshRows, applyImportPlan, assembleAvatars, avatarWrites, batchByLevel, countReferences, expandHome, finalUpdateRows,
  LAENDER_FILES, gemeindenLeft, indexEntries, installWriteGuard, laenderMisses, laenderPath, locationWrites, pickPlaceAvatar, mergeCredits, mergesWithTargets, parentLinks,
  MIN_CLIENT_VERSION, PLAN_VERSION, assertClientsReleased, assertPlanFresh, canonicalOkeys, compareSemver,
  parseArgs, planAlbumMove, planRetireGemeinden, rewritePatch, rewriteValue, serializeIndex, sha256, storedRows, validatePlan, wikimediaDecisions,
} from './import.logic.mjs';
import { applyPlan, planAdoptions, planDiff, referenceRewrites } from './match.logic.mjs';
import { planYearlyUpdate } from './update.logic.mjs';
import { svgUploadBytes } from './wikidata.logic.mjs';

// ---- fixtures -----------------------------------------------------------------------------------------------------

const p = (key, value) => ({ key, value: String(value) });
const row = (okey, type, parentKey, name, extra = {}) => ({
  okey, type, parentKey, name, address: '', aliases: [], properties: [], index: `n:${name} a:`, ...extra,
});
const ROWS = [
  row('ct-eu', 'continent', '', 'Europe', { latitude: 48, longitude: 10 }),
  row('cc-ch', 'country', 'ct-eu', 'Switzerland', { latitude: 46.8, longitude: 8.2, properties: [p('iso3166_1', 'CH')] }),
  row('rg-ch-zh', 'region', 'cc-ch', 'Zürich', { latitude: 47.4, longitude: 8.6, aliases: ['Zurich', 'Zurigo'] }),
  row('ds-ch-112', 'district', 'rg-ch-zh', 'Bezirk Meilen', { latitude: 47.27, longitude: 8.64 }),
  row('ch-158', 'city', 'ds-ch-112', 'Stäfa', { latitude: 47.24, longitude: 8.72, aliases: ['Staefa'], properties: [p('bfsNr', 158)] }),
  row('ch-151', 'city', 'ds-ch-112', 'Erlenbach (ZH)', { latitude: 47.3, longitude: 8.59, properties: [p('bfsNr', 151)] }),
  row('chl-158-uerikon', 'locality', 'ch-158', 'Uerikon', { latitude: 47.23, longitude: 8.76 }),
];
// two tenants hold Stäfa; bka's has more references and is adopted, elab's is merged into it
const TENANT = [
  { okey: 'bka-staefa', tenants: ['bka'], type: 'city', name: 'Stäfa, Switzerland', latitude: 47.24, longitude: 8.72, properties: [p('bfsNr', 158)], tags: '@tag.diary', notes: 'home', placeId: 'gp-1', what3words: 'a.b.c' },
  { okey: 'elab-city-158', tenants: ['elab'], type: 'city', name: 'Stäfa', latitude: 47.24, longitude: 8.72, properties: [p('bfsNr', 158)] },
  { okey: 'bka-hut', tenants: ['bka'], type: 'restaurant', name: 'Hut', latitude: 47.241, longitude: 8.721 },
  { okey: 'bka-uerikon-marker', tenants: ['bka'], type: 'geomarker', name: 'Uerikon', latitude: 47.231, longitude: 8.761 },
];
const REFS = new Map([['bka-staefa', 5], ['elab-city-158', 1]]);

/** Wraps rows, existing docs and reference docs into a full plan, the way the CLI does. */
function buildPlan({ confirmProposed = false, refDocs = new Map(), existingShared = [], tenant = TENANT } = {}) {
  const adoption = planAdoptions(tenant, ROWS, REFS, existingShared, { confirmProposed });
  const applied = applyPlan(ROWS, adoption, existingShared);
  const diff = planDiff(applied.rows, existingShared, adoption);
  return {
    version: PLAN_VERSION, kind: 'import', createdAt: '2026-12-14T00:00:00Z', projectId: 'bkaiser-org', rowCount: ROWS.length,
    adoption,
    locationWrites: locationWrites(diff, adoption),
    parentLinks: parentLinks(adoption),
    merges: mergesWithTargets(adoption, refDocs),
    uploads: [],
    avatars: [],
    credits: {},
    index: { entries: indexEntries(ROWS, applied.okeyMap) },
  };
}

// ---- a fake Firestore ---------------------------------------------------------------------------------------------

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(a, b) {
  const out = { ...(a ?? {}) };
  for (const [k, v] of Object.entries(b)) out[k] = isMap(v) && isMap(out[k]) ? deepMerge(out[k], v) : clone(v);
  return out;
}
function setDotted(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (const part of parts.slice(0, -1)) { if (!isMap(cur[part])) cur[part] = {}; cur = cur[part]; }
  cur[parts.at(-1)] = clone(value);
}

class FakeDb {
  constructor(docs = {}) {
    this.docs = new Map(Object.entries(docs).map(([k, v]) => [k, clone(v)]));
    this.commits = [];
  }
  doc(path) { return { path, id: path.split('/').pop() }; }
  collection(c) { return { doc: (id) => this.doc(`${c}/${id}`) }; }
  async getAll(...refs) {
    return refs.map((r) => {
      const d = this.docs.get(r.path);
      return { id: r.id, exists: d !== undefined, data: () => clone(d) };
    });
  }
  batch() {
    const ops = [];
    const db = this;
    return {
      set(ref, data, opts) { ops.push({ op: 'set', path: ref.path, data: clone(data), merge: !!opts?.merge }); },
      update(ref, data) { ops.push({ op: 'update', path: ref.path, data: clone(data) }); },
      async commit() {
        if (ops.length > BATCH_LIMIT) throw new Error(`batch of ${ops.length}`);
        for (const o of ops) if (o.op === 'update' && !db.docs.has(o.path)) throw new Error(`update of missing ${o.path}`);
        for (const o of ops) {
          if (o.op === 'set') db.docs.set(o.path, o.merge ? deepMerge(db.docs.get(o.path), o.data) : o.data);
          else { const d = clone(db.docs.get(o.path)); for (const [k, v] of Object.entries(o.data)) setDotted(d, k, v); db.docs.set(o.path, d); }
        }
        db.commits.push(ops);
      },
    };
  }
}

function fakeIo(db, extra = {}) {
  const io = {
    db,
    uploaded: [],
    credits: extra.credits ?? null,
    index: undefined,
    readSvg: async (f) => extra.svgs[f],
    upload: async (storagePath, bytes, contentType) => { io.uploaded.push({ storagePath, bytes, contentType }); },
    readCredits: async () => io.credits,
    writeCredits: async (obj) => { io.credits = obj; },
    writeIndex: async (text) => { io.index = text; },
  };
  return io;
}

const tenantDocs = (list = TENANT) => Object.fromEntries(list.map(({ okey, ...d }) => [`locations/${okey}`, d]));

// ---- arguments ----------------------------------------------------------------------------------------------------

test('--write without --plan is refused; ~ is expanded', () => {
  assert.throws(() => parseArgs(['--write'], '/home/u'), /--write needs --plan/);
  assert.equal(parseArgs(['--write', '--plan=~/runs/p.json', '--functions-deployed'], '/home/u').plan, '/home/u/runs/p.json');
  assert.equal(expandHome('~', '/home/u'), '/home/u');
  assert.equal(expandHome('/abs/~x', '/home/u'), '/abs/~x');
  assert.deepEqual(parseArgs([], '/h'), { write: false, update: false, confirmProposed: false, retireGemeinden: false, functionsDeployed: false, plan: undefined });
  assert.equal(parseArgs(['--confirm-proposed'], '/h').confirmProposed, true);
  assert.throws(() => parseArgs(['--wirte'], '/h'), /unknown argument/);
  assert.throws(() => parseArgs(['--write', '--plan=/p', '--update', '--functions-deployed'], '/h'), /--update/);
  assert.deepEqual(parseArgs(['--retire-gemeinden', '--write', '--functions-deployed'], '/h'), { write: true, update: false, confirmProposed: false, retireGemeinden: true, functionsDeployed: true, plan: undefined });
  assert.throws(() => parseArgs(['--retire-gemeinden', '--plan=/p'], '/h'), /stands alone/);
  assert.throws(() => parseArgs(['--retire-gemeinden', '--write'], '/h'), /needs --functions-deployed.*deploy functions -> import --write.*backfill.*--retire-gemeinden --write --functions-deployed/);
  assert.throws(() => parseArgs(['--functions-deployed'], '/h'), /belongs to --write/);
  assert.equal(parseArgs(['--retire-gemeinden'], '/h').retireGemeinden, true); // dry run needs no flag
});

test('I4: the import --write needs --functions-deployed and names the operator order', () => {
  assert.throws(() => parseArgs(['--write', '--plan=/p'], '/h'), /--write needs --functions-deployed.*deploy functions from HEAD.*release every app.*minVersion.*--functions-deployed/);
  assert.deepEqual(parseArgs(['--write', '--plan=/p', '--functions-deployed'], '/h'), { write: true, update: false, confirmProposed: false, retireGemeinden: false, functionsDeployed: true, plan: '/p' });
  assert.throws(() => parseArgs(['--plan=/p', '--functions-deployed'], '/h'), /belongs to --write/);
});

test('C1: --write refuses until app-version minVersion is at least MIN_CLIENT_VERSION', () => {
  assert.equal(MIN_CLIENT_VERSION, '7.70.11');
  assert.equal(compareSemver('7.70.11', '7.70.11'), 0);
  assert.equal(compareSemver('7.70.10', '7.70.11'), -1);
  assert.equal(compareSemver('7.71.0', '7.70.11'), 1);
  assert.equal(compareSemver('7.70.9', '7.70.11'), -1, 'numeric, not lexical');
  assert.equal(compareSemver('8', '7.70.11'), 1);
  assert.throws(() => assertClientsReleased({ minVersion: '7.70.0' }), /minVersion is 7\.70\.0, below 7\.70\.11.*Release all apps.*raise app-version\/app-version\.minVersion.*Native store builds.*ignore minVersion/);
  assert.throws(() => assertClientsReleased(undefined), /minVersion is missing/);
  assert.throws(() => assertClientsReleased({ minVersion: '7.70.10' }), /below/);
  assert.doesNotThrow(() => assertClientsReleased({ minVersion: '7.70.11' }));
  assert.doesNotThrow(() => assertClientsReleased({ minVersion: '7.71.0' }));
});

test('I2: a plan with a missing, unreadable, future or > 48 h old createdAt is stale; an old plan version is refused', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  assert.doesNotThrow(() => assertPlanFresh({ createdAt: '2026-12-15T00:00:00Z' }, now));
  assert.throws(() => assertPlanFresh({}, now), /no valid createdAt/);
  assert.throws(() => assertPlanFresh({ createdAt: 'yesterday' }, now), /no valid createdAt/);
  assert.throws(() => assertPlanFresh({ createdAt: null }, now), /no valid createdAt/);
  assert.throws(() => assertPlanFresh({ createdAt: '2026-12-13T11:00:00Z' }, now), /49 h old/);
  assert.throws(() => assertPlanFresh({ createdAt: '2026-12-16T12:00:00Z' }, now), /future/);
  assert.ok(PLAN_VERSION >= 2);
  assert.throws(() => validatePlan({ ...buildPlan(), version: 1 }), /plan version 1 is not/);
});

test('I1: the yearly update keeps `o` for a stored adopted place', () => {
  const stored = [{ okey: 'bka-staefa', type: 'city', tenants: ['system'], name: 'Stäfa', parentKey: 'ds-ch-112', properties: [p('bfsNr', 158)] }];
  const canon = canonicalOkeys(ROWS, stored);
  assert.deepEqual([...canon], [['bka-staefa', 'ch-158']]);
  const entries = indexEntries([{ ...ROWS[4], okey: 'bka-staefa' }, ROWS[5]], new Map(), canon);
  assert.equal(entries.find((e) => e.k === 'bka-staefa').o, 'ch-158');
  assert.equal(entries.find((e) => e.k === 'ch-151').o, undefined);
});

// ---- batches ------------------------------------------------------------------------------------------------------

test('batches: top level first, one level per batch, at most 400', () => {
  const writes = [];
  for (let i = 0; i < 450; i++) writes.push({ okey: `gn-${String(i).padStart(4, '0')}`, type: 'city', op: 'create', data: {} });
  writes.push({ okey: 'chl-1-a', type: 'locality', op: 'create', data: {} });
  writes.push({ okey: 'rg-x', type: 'region', op: 'create', data: {} });
  writes.push({ okey: 'cc-ch', type: 'country', op: 'adopt', data: {} });
  writes.push({ okey: 'ct-eu', type: 'continent', op: 'create', data: {} });
  const batches = batchByLevel(writes);
  assert.deepEqual(batches.map((b) => [b[0].type, b.length]), [['continent', 1], ['country', 1], ['region', 1], ['city', 400], ['city', 50], ['locality', 1]]);
  for (const b of batches) assert.equal(new Set(b.map((w) => w.type)).size, 1);
});

test('plan writes are shared docs ordered by level; the adopted doc keeps its okey', () => {
  const plan = buildPlan();
  const types = plan.locationWrites.map((w) => w.type);
  assert.deepEqual(types, [...types].sort((a, b) => ['continent', 'country', 'region', 'district', 'city', 'locality'].indexOf(a) - ['continent', 'country', 'region', 'district', 'city', 'locality'].indexOf(b)));
  const adopt = plan.locationWrites.find((w) => w.op === 'adopt');
  assert.equal(adopt.okey, 'bka-staefa');
  assert.deepEqual(adopt.data.tenants, ['system']);
  assert.equal(adopt.data.tags, '');
  assert.equal(adopt.data.notes, '');
  assert.equal(adopt.data.parentKey, 'ds-ch-112');
  assert.equal('aliases' in adopt.data, false);
  assert.equal('okey' in adopt.data, false);
  // Uerikon hangs from the adopted doc
  assert.equal(plan.locationWrites.find((w) => w.okey === 'chl-158-uerikon').data.parentKey, 'bka-staefa');
  assert.equal(plan.locationWrites.some((w) => w.okey === 'ch-158'), false);
  for (const w of plan.locationWrites) assert.equal(Object.values(w.data).includes(undefined), false);
});

// ---- rewrites -----------------------------------------------------------------------------------------------------

test('list rewrites dedupe; avatar lists rewrite only location entries', () => {
  assert.deepEqual(rewriteValue('string-list', ['a', 'old', 'new', 'b'], 'old', 'new'), ['a', 'new', 'b']);
  assert.deepEqual(rewriteValue('string-list', ['old', 'new'], 'old', 'new'), ['new']);
  assert.equal(rewriteValue('string-list', ['a'], 'old', 'new'), undefined);
  const list = [
    { key: 'old', modelType: 'location', name1: 'Stäfa' },
    { key: 'old', modelType: 'person', name1: 'P' },
    { key: 'new', modelType: 'location', name1: 'Stäfa, CH' },
  ];
  assert.deepEqual(rewriteValue('avatar-list', list, 'old', 'new'), [
    { key: 'new', modelType: 'location', name1: 'Stäfa' },
    { key: 'old', modelType: 'person', name1: 'P' },
  ]);
  assert.equal(rewriteValue('string', 'old', 'old', 'new'), 'new');
  assert.equal(rewriteValue('string', 'x', 'old', 'new'), undefined);
});

test('rewrites touch only docs of the duplicate\'s tenants', () => {
  const rws = referenceRewrites('elab-city-158', 'bka-staefa', ['elab']);
  const mine = { tenants: ['elab'], properties: { locationKey: 'elab-city-158', compareKeys: ['elab-city-158', 'bka-staefa'] } };
  const other = { tenants: ['scs'], properties: { locationKey: 'elab-city-158' } };
  const sectionRws = rws.filter((r) => r.collection === 'sections');
  assert.deepEqual(rewritePatch(mine, sectionRws), { 'properties.locationKey': 'bka-staefa', 'properties.compareKeys': ['bka-staefa'] });
  assert.equal(rewritePatch(other, sectionRws), undefined);
  assert.equal(rewritePatch({ tenants: ['elab', 'scs'], locationKey: 'elab-city-158' }, rws.filter((r) => r.collection === 'docs'))['locationKey'], 'bka-staefa');
});

test('diaryAlbums: moved to the new id, combined with an existing album, source archived', () => {
  const rw = referenceRewrites('old', 'new', ['bka']).find((r) => r.kind === 'doc-id');
  const src = { tenants: ['bka'], authorKey: 'u1', kind: 'location', title: 'Stäfa', notes: 'first', ref: { key: 'old', modelType: 'location' } };
  const moved = planAlbumMove('bka__u1__location__old', src, rw, undefined);
  assert.equal(moved.targetId, 'bka__u1__location__new');
  assert.equal(moved.target.ref.key, 'new');
  assert.equal(moved.target.title, 'Stäfa');
  assert.deepEqual(moved.sourcePatch, { isArchived: true });
  const combined = planAlbumMove('bka__u1__location__old', src, rw, { notes: 'second', title: 'Mine', ref: { key: 'new' } });
  assert.deepEqual(combined.target, { notes: 'second\n\nfirst' });
  assert.equal(planAlbumMove('x', src, rw, { notes: 'second\n\nfirst' }).target.notes, 'second\n\nfirst'); // idempotent
  assert.equal(planAlbumMove('x', { ...src, kind: 'person' }, rw), undefined);
  assert.equal(planAlbumMove('x', { ...src, tenants: ['scs'] }, rw), undefined);
  assert.equal(planAlbumMove('x', { ...src, isArchived: true }, rw), undefined);
});

test('reference counts over every REFERENCE_FIELDS path', () => {
  const docs = new Map([
    ['diaries', [{ path: 'diaries/1', data: { locations: [{ key: 'a', modelType: 'location' }, { key: 'a', modelType: 'location' }, { key: 'b', modelType: 'person' }] } }]],
    ['sections', [{ path: 'mailPages/m/sections/s', data: { properties: { locationKeys: ['a', 'b'], zoom: { locationKey: 'b' } } } }]],
    ['diaryAlbums', [{ path: 'diaryAlbums/x', data: { kind: 'location', ref: { key: 'b' } } }, { path: 'diaryAlbums/y', data: { kind: 'person', ref: { key: 'b' } } }]],
  ]);
  const c = countReferences(docs, ['a', 'b']);
  assert.equal(c.get('a'), 2);
  assert.equal(c.get('b'), 3);
});

test('I3: diaries.albumKeys (location.<key>) is rewritten and deduped, and not counted as a reference', () => {
  const rw = referenceRewrites('bka__zurich', 'bka__zuerich', ['bka']).filter((r) => r.collection === 'diaries' && r.field === 'albumKeys');
  assert.equal(rw.length, 1);
  assert.equal(rw[0].oldKey, 'location.bka__zurich');
  assert.equal(rw[0].newKey, 'location.bka__zuerich');
  assert.equal(rw[0].dedupe, true);
  // the live doc diaries/bka__owner_bka__19991220 holds both keys
  const diary = { tenants: ['bka'], albumKeys: ['location.bka__zuerich', 'location.bka__zurich', 'tag.diary'] };
  assert.deepEqual(rewritePatch(diary, rw), { albumKeys: ['location.bka__zuerich', 'tag.diary'] });
  assert.equal(rewritePatch({ tenants: ['bka'], albumKeys: ['bka__zurich'] }, rw), undefined, 'an unprefixed value is no album key');
  const docs = new Map([['diaries', [{ path: 'diaries/1', data: { albumKeys: ['location.a'], locations: [{ key: 'a', modelType: 'location' }] } }]]]);
  assert.equal(countReferences(docs, ['a']).get('a'), 1);
});

// ---- index --------------------------------------------------------------------------------------------------------

test('index entries use the final okeys and serialize deterministically', () => {
  const plan = buildPlan();
  const keys = plan.index.entries.map((e) => e.k);
  assert.ok(keys.includes('bka-staefa'));
  assert.ok(!keys.includes('ch-158'));
  const staefa = plan.index.entries.find((e) => e.k === 'bka-staefa');
  assert.deepEqual(staefa, { k: 'bka-staefa', o: 'ch-158', n: 'Stäfa', a: ['Staefa'], p: '', t: 'city', lat: 47.24, lng: 8.72 });
  assert.equal(plan.index.entries.find((e) => e.k === 'ch-151').o, undefined, 'no o when the okey is the generated one');
  assert.match(serializeIndex(plan.index.entries), /\{"k":"bka-staefa","o":"ch-158","n":"Stäfa"/);
  assert.deepEqual(keys, [...keys].sort());
  const a = serializeIndex(plan.index.entries);
  assert.equal(a, serializeIndex([...plan.index.entries].reverse()));
  assert.deepEqual(JSON.parse(a), plan.index.entries);
  assert.throws(() => serializeIndex([{ k: 'x', n: 'y'.repeat(3 * 1024 * 1024), a: [], p: '', t: 'city', lat: 0, lng: 0 }]), /above/);
});

// ---- proposals ----------------------------------------------------------------------------------------------------

test('a proposal is listed but not applied without --confirm-proposed', async () => {
  const plan = buildPlan();
  const proposal = plan.adoption.entries.find((e) => e.action === 'proposal');
  assert.equal(proposal.okey, 'bka-uerikon-marker');
  assert.equal(plan.locationWrites.some((w) => w.okey === 'bka-uerikon-marker'), false);
  assert.ok(plan.locationWrites.some((w) => w.okey === 'chl-158-uerikon'));
  // a hand-edited plan that turns the proposal into an adopt is refused before anything is written
  const tampered = structuredClone(plan);
  tampered.adoption.entries.push({ action: 'adopt', rowOkey: 'chl-158-uerikon', okey: 'bka-uerikon-marker', proposed: true, tenants: ['bka'], refCount: 0, doc: {} });
  assert.throws(() => validatePlan(tampered), /without --confirm-proposed/);
  const db = new FakeDb(tenantDocs());
  await assert.rejects(applyImportPlan(tampered, fakeIo(db)), /without --confirm-proposed/);
  assert.equal(db.commits.length, 0);
  const sneaky = structuredClone(plan);
  sneaky.locationWrites.push({ okey: 'bka-uerikon-marker', type: 'locality', op: 'adopt', data: { tenants: ['system'] } });
  assert.throws(() => validatePlan(sneaky), /unconfirmed proposal/);
  // with the flag the marker is adopted as the locality
  const confirmed = buildPlan({ confirmProposed: true });
  assert.equal(confirmed.locationWrites.find((w) => w.okey === 'bka-uerikon-marker')?.op, 'adopt');
  assert.doesNotThrow(() => validatePlan(confirmed));
});

// ---- applying -----------------------------------------------------------------------------------------------------

test('applyImportPlan: levels in order, adoption merges, rewrites, albums, archive, avatars, credits, index; idempotent', async () => {
  const docs = {
    ...tenantDocs(),
    'diaries/d1': { tenants: ['elab'], locations: [{ key: 'elab-city-158', modelType: 'location' }, { key: 'bka-staefa', modelType: 'location' }] },
    'diaries/d2': { tenants: ['scs'], locations: [{ key: 'elab-city-158', modelType: 'location' }] },
    'mailPages/m1/sections/s1': { tenants: ['elab'], properties: { locationKeys: ['elab-city-158'], zoom: { locationKey: 'elab-city-158' } } },
    'diaryAlbums/elab__u1__location__elab-city-158': { tenants: ['elab'], authorKey: 'u1', kind: 'location', title: 'Stäfa', notes: 'n1', ref: { key: 'elab-city-158', modelType: 'location' } },
    'avatars/location.bka-hand': { tenants: ['system'], storagePath: 'tenant/bka/hand.png' },
  };
  const refDocs = new Map();
  for (const [path, data] of Object.entries(docs)) {
    const parts = path.split('/');
    const collection = parts.at(-2);
    if (!refDocs.has(collection)) refDocs.set(collection, []);
    refDocs.get(collection).push({ path, id: parts.at(-1), data });
  }
  const plan = buildPlan({ refDocs });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';
  plan.uploads = [{ qid: 'Q68', file: 'Staefa.svg', storagePath: 'general/wikimedia/Q68.svg', svgPath: '/c/a.svg', sha256: sha256(svgUploadBytes(svg)) }];
  plan.avatars = [{ okey: 'bka-staefa', qid: 'Q68', storagePath: 'general/wikimedia/Q68.svg' }, { okey: 'bka-hand', qid: 'Q1', storagePath: 'general/wikimedia/Q1.svg' }];
  plan.credits = { Q68: { author: 'A', licence: 'CC BY-SA 4.0', licenceUrl: 'https://x', source: 'https://y' } };
  const db = new FakeDb(docs);
  const io = fakeIo(db, { svgs: { '/c/a.svg': svg }, credits: { Q1: { author: 'old' } } });
  await applyImportPlan(plan, io);

  // locations: one level per commit, in order
  const levels = ['continent', 'country', 'region', 'district', 'city', 'locality'];
  const firstLevel = db.commits.slice(0, 6).map((ops) => db.docs.get(ops[0].path).type);
  assert.deepEqual(firstLevel, levels);
  const staefa = db.docs.get('locations/bka-staefa');
  assert.deepEqual(staefa.tenants, ['system']);
  assert.equal(staefa.tags, '');
  assert.equal(staefa.notes, '');
  assert.equal(staefa.placeId, 'gp-1'); // merge, not overwrite
  assert.equal(staefa.what3words, 'a.b.c');
  assert.equal(staefa.name, 'Stäfa');
  assert.equal(db.docs.get('locations/chl-158-uerikon').parentKey, 'bka-staefa');
  assert.equal(db.docs.get('locations/bka-hut').parentKey, 'bka-staefa'); // parent-only
  // the duplicate: references rewritten in its tenant only, deduped, then archived
  assert.deepEqual(db.docs.get('diaries/d1').locations, [{ key: 'bka-staefa', modelType: 'location' }]);
  assert.deepEqual(db.docs.get('diaries/d2').locations, [{ key: 'elab-city-158', modelType: 'location' }]);
  assert.deepEqual(db.docs.get('mailPages/m1/sections/s1').properties, { locationKeys: ['bka-staefa'], zoom: { locationKey: 'bka-staefa' } });
  assert.equal(db.docs.get('diaryAlbums/elab__u1__location__bka-staefa').ref.key, 'bka-staefa');
  assert.equal(db.docs.get('diaryAlbums/elab__u1__location__elab-city-158').isArchived, true);
  assert.equal(db.docs.get('locations/elab-city-158').isArchived, true);
  assert.ok(db.docs.has('locations/elab-city-158')); // never deleted
  // avatars, uploads, credits, index
  assert.deepEqual(io.uploaded.map((u) => [u.storagePath, u.contentType, u.bytes.toString('utf8')]), [['general/wikimedia/Q68.svg', 'image/svg+xml', svg]]);
  assert.equal(db.docs.get('avatars/location.bka-staefa').storagePath, 'general/wikimedia/Q68.svg');
  assert.equal(db.docs.get('avatars/location.bka-hand').storagePath, 'tenant/bka/hand.png');
  assert.deepEqual(Object.keys(io.credits), ['Q1', 'Q68']);
  assert.equal(io.index, serializeIndex(plan.index.entries));

  // a second run changes nothing
  const before = JSON.stringify([...db.docs].sort());
  await applyImportPlan(plan, io);
  assert.equal(JSON.stringify([...db.docs].sort()), before);
});

test('applyImportPlan writes the parent-only parentKey of tenant docs after the shared avatar docs', async () => {
  const docs = { ...tenantDocs() };
  const plan = buildPlan({});
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';
  plan.uploads = [{ qid: 'Q68', file: 'Staefa.svg', storagePath: 'general/wikimedia/Q68.svg', svgPath: '/c/a.svg', sha256: sha256(svgUploadBytes(svg)) }];
  plan.avatars = [{ okey: 'bka-staefa', qid: 'Q68', storagePath: 'general/wikimedia/Q68.svg' }];
  assert.ok(plan.parentLinks.length > 0);
  const db = new FakeDb(docs);
  await applyImportPlan(plan, fakeIo(db, { svgs: { '/c/a.svg': svg } }));
  const flat = db.commits.flat();
  const avatarAt = flat.findIndex((o) => o.path.startsWith('avatars/'));
  const linkIdx = plan.parentLinks.map((p) => flat.findIndex((o) => o.op === 'update' && o.path === `locations/${p.okey}` && o.data.parentKey === p.parentKey));
  assert.ok(avatarAt >= 0);
  for (const i of linkIdx) assert.ok(i > avatarAt, 'parent link written before the avatar docs');
});

test('--retire-gemeinden: orphans never block, tenant and shared avatars do; labels; dry run deletes nothing', () => {
  const locations = new Map([
    ['t1', { tenants: ['bka'], type: 'address', name: 'Hut' }],
    ['ch-1', { tenants: ['system'], type: 'city', name: 'Naters' }],
    ['ok', { tenants: ['bka'], type: 'address' }],
  ]);
  const g = (okey) => [`location.${okey}`, { storagePath: `general/gemeinden/zh/${okey}.png` }];
  const fine = [['location.ok', { storagePath: 'general/wikimedia/Q1.svg' }], ['location.hand', { storagePath: 'tenant/bka/x.png' }]];
  // nothing left: delete with write, dry run without
  assert.deepEqual(planRetireGemeinden(fine, locations, true), { action: 'delete', orphans: [], blocking: [], deleteOrphans: false });
  assert.equal(planRetireGemeinden(fine, locations, false).action, 'dry-run');
  // an orphan alone: with write its avatar doc goes first, then the prefix; without write nothing is deleted
  const orphanOnly = [...fine, g('gone')];
  const w = planRetireGemeinden(orphanOnly, locations, true);
  assert.equal(w.action, 'delete');
  assert.equal(w.deleteOrphans, true);
  assert.deepEqual(w.orphans.map((o) => [o.id, o.kind]), [['location.gone', 'orphan']]);
  const d = planRetireGemeinden(orphanOnly, locations, false);
  assert.equal(d.action, 'dry-run');
  assert.equal(d.deleteOrphans, false);
  // orphan + tenant (+ shared): refuse, list all with labels; orphans are not counted as blocking
  const mixed = [...fine, g('gone'), g('t1'), g('ch-1'), ['location.archived-orphan', { storagePath: 'general/gemeinden/be/y.png', isArchived: true }]];
  for (const write of [true, false]) {
    const r = planRetireGemeinden(mixed, locations, write);
    assert.equal(r.action, 'refuse');
    assert.deepEqual(r.blocking.map((x) => [x.id, x.kind, x.name]), [['location.ch-1', 'shared', 'Naters'], ['location.t1', 'tenant', 'Hut']]);
    assert.deepEqual(r.orphans.map((x) => x.id), ['location.archived-orphan', 'location.gone']);
    assert.equal(r.deleteOrphans, write);
  }
});

test('applyImportPlan refuses a stale plan and an SVG that differs from the plan', async () => {
  const plan = buildPlan();
  await assert.rejects(applyImportPlan(plan, fakeIo(new FakeDb({}))), /plan is stale/);
  const ok = structuredClone(plan);
  ok.uploads = [{ qid: 'Q68', storagePath: 'general/wikimedia/Q68.svg', svgPath: '/a', sha256: 'nope' }];
  await assert.rejects(applyImportPlan(ok, fakeIo(new FakeDb(tenantDocs()), { svgs: { '/a': '<svg/>' } })), /differs from the plan/);
  const bad = structuredClone(plan);
  bad.uploads = [{ qid: '../x', storagePath: 'general/x.svg' }];
  assert.throws(() => validatePlan(bad), /bad upload/);
});

// ---- avatars ------------------------------------------------------------------------------------------------------

test('avatar writes skip hand uploads and unchanged ones; gemeinden left over are listed', () => {
  const existing = new Map([
    ['location.a', { storagePath: 'general/gemeinden/zh/8712_Staefa_zh.png' }],
    ['location.b', { storagePath: 'tenant/x.jpg' }],
    ['location.c', { storagePath: 'general/wikimedia/Q3.svg' }],
    ['location.d', { storagePath: 'general/gemeinden/zh/x.png' }],
  ]);
  const { writes, skipped } = avatarWrites([{ okey: 'a', qid: 'Q1' }, { okey: 'b', qid: 'Q2' }, { okey: 'c', qid: 'Q3' }], existing);
  assert.deepEqual(writes, [{ okey: 'a', qid: 'Q1', storagePath: 'general/wikimedia/Q1.svg' }]);
  assert.deepEqual(skipped, [{ okey: 'b', storagePath: 'tenant/x.jpg' }]);
  assert.deepEqual(gemeindenLeft(existing, writes), [{ id: 'location.d', storagePath: 'general/gemeinden/zh/x.png' }]);
  assert.deepEqual(mergeCredits({ Q2: 1, Q1: 0 }, { Q1: 2 }), { Q1: 2, Q2: 1 });
});

// ---- dry-run guard ------------------------------------------------------------------------------------------------

test('the write guard blocks writes and restores them', () => {
  class Batch { set() { return 'ok'; } commit() { return 'ok'; } }
  const restore = installWriteGuard([[Batch.prototype, ['set', 'commit', 'missing']]]);
  assert.throws(() => new Batch().set(), /dry run: set\(\) is a write/);
  assert.throws(() => new Batch().commit(), /blocked/);
  restore();
  assert.equal(new Batch().commit(), 'ok');
});

// ---- the yearly update --------------------------------------------------------------------------------------------

test('update: an adopted world city keeps its okey; a renamed place gets new search text', () => {
  const stored = [
    { okey: 'ct-eu', tenants: ['system'], type: 'continent', parentKey: '', name: 'Europe', index: 'n:Europe a:', properties: [] },
    { okey: 'cc-dk', tenants: ['system'], type: 'country', parentKey: 'ct-eu', name: 'Denmark', address: 'Europe', index: 'n:Denmark a:', properties: [p('iso3166_1', 'DK')] },
    { okey: 'bka-cph', tenants: ['system'], type: 'city', parentKey: 'cc-dk', name: 'Copenhagen', address: 'Denmark', index: 'n:Copenhagen a:Kopenhagen', properties: [p('geonameid', 2618425)] },
  ];
  const fresh = [
    row('ct-eu', 'continent', '', 'Europe'),
    row('cc-dk', 'country', 'ct-eu', 'Denmark', { properties: [p('iso3166_1', 'DK')] }),
    row('gn-2618425', 'city', 'cc-dk', 'København', { aliases: ['Copenhagen'], properties: [p('geonameid', 2618425)] }),
  ];
  const oldRows = storedRows(stored, new Map([['bka-cph', ['Kopenhagen']]]));
  const changes = planYearlyUpdate(oldRows, alignFreshRows(fresh, stored), [], []);
  assert.deepEqual(changes.map((c) => c.change), ['rename']);
  const final = finalUpdateRows(oldRows, changes);
  const cph = final.find((r) => r.okey === 'bka-cph');
  assert.equal(cph.index, 'n:København a:Kopenhagen');
  const diff = planDiff(final, stored);
  assert.deepEqual(diff.creates, []);
  assert.deepEqual(diff.updates.map((u) => [u.okey, u.changes]), [['bka-cph', ['name', 'index']]]);
  assert.deepEqual(locationWrites(diff, null).map((w) => w.op), ['update']);
});

// ---- country flags from general/laender (spec §8.2 table) ---------------------------------------------------------

test('a country uses its general/laender flag; regions without a coat fall back to it; misses keep the Wikidata flag', () => {
  const files = new Set(['schweiz', 'deutschland']);
  const rows = [
    row('ct-eu', 'continent', '', 'Europe'),
    row('cc-ch', 'country', 'ct-eu', 'Switzerland', { properties: [p('iso3166_1', 'CH'), p('wikidata', 'Q39')] }),
    row('cc-fo', 'country', 'ct-eu', 'Faroe Islands', { properties: [p('iso3166_1', 'FO'), p('wikidata', 'Q4628')] }),
    row('rg-ch-zh', 'region', 'cc-ch', 'Zürich', { properties: [p('wikidata', 'Q11943')] }),
    row('rg-ch-gl', 'region', 'cc-ch', 'Glarus', { properties: [p('wikidata', 'Q11922')] }),
    row('ch-1632', 'city', 'rg-ch-gl', 'Glarus Süd', { properties: [p('wikidata', 'Q70052')] }),
    row('rg-fo-1', 'region', 'cc-fo', 'Streymoy', {}),
  ];
  const pictures = new Map([
    ['Q39', { flag: 'Flag of Switzerland.svg' }], ['Q4628', { flag: 'Flag of the Faroe Islands.svg' }],
    ['Q11943', { coat: 'Wappen Zürich.svg' }], ['Q70052', {}],
  ]);
  const parents = new Map(rows.map((r) => [r.okey, r]));
  const pick = (okey) => pickPlaceAvatar(parents.get(okey), pictures, parents, files);
  assert.deepEqual(pick('cc-ch'), { storagePath: 'general/laender/schweiz.svg' });
  assert.deepEqual(pick('rg-ch-zh'), { storagePath: 'general/wikimedia/Q11943.svg', qid: 'Q11943', file: 'Wappen Zürich.svg' });
  assert.deepEqual(pick('rg-ch-gl'), { storagePath: 'general/laender/schweiz.svg' });
  assert.deepEqual(pick('ch-1632'), { storagePath: 'general/laender/schweiz.svg' });
  assert.deepEqual(pick('cc-fo'), { storagePath: 'general/wikimedia/Q4628.svg', qid: 'Q4628', file: 'Flag of the Faroe Islands.svg' });
  assert.deepEqual(pick('rg-fo-1'), { storagePath: 'general/wikimedia/Q4628.svg', qid: 'Q4628', file: 'Flag of the Faroe Islands.svg' });
  assert.equal(pick('ct-eu'), undefined);
  assert.deepEqual(laenderMisses(rows, files), [{ okey: 'cc-fo', name: 'Faroe Islands', iso: 'FO' }]);
  assert.equal(laenderPath(rows[1], new Set()), undefined); // the file must exist in Storage
  // the avatar doc points to our own file: no upload, no Q-id
  const { writes } = avatarWrites([{ okey: 'cc-ch', storagePath: 'general/laender/schweiz.svg' }], new Map());
  assert.deepEqual(writes, [{ okey: 'cc-ch', storagePath: 'general/laender/schweiz.svg' }]);
  // the map: ISO alpha-2 keys, one file per country
  for (const [iso, name] of Object.entries(LAENDER_FILES)) assert.match(iso, /^[A-Z]{2}$/) && assert.match(name, /^[A-Za-z]+$/);
  assert.equal(new Set(Object.values(LAENDER_FILES)).size, Object.keys(LAENDER_FILES).length);
  assert.equal(LAENDER_FILES.GB, 'uk');
  assert.equal(LAENDER_FILES.AT, 'oesterreich');
});

test('an Illustrator SVG is uploaded as its entity-expanded text', async () => {
  const raw = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.0//EN" "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd" [\n<!ENTITY ns_svg "http://www.w3.org/2000/svg">\n]>\n<svg xmlns="&ns_svg;"><rect/></svg>';
  const expanded = '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>';
  const plan = buildPlan();
  plan.uploads = [{ qid: 'Q1', storagePath: 'general/wikimedia/Q1.svg', svgPath: '/a', sha256: sha256(svgUploadBytes(expanded)) }];
  plan.avatars = [{ okey: 'cc-ch', storagePath: 'general/laender/schweiz.svg' }];
  const db = new FakeDb(tenantDocs());
  const io = fakeIo(db, { svgs: { '/a': raw } });
  await applyImportPlan(plan, io);
  assert.equal(io.uploaded[0].bytes.toString('utf8'), expanded);
  assert.equal(db.docs.get('avatars/location.cc-ch').storagePath, 'general/laender/schweiz.svg');
  const bad = structuredClone(plan);
  bad.avatars = [{ okey: 'cc-ch', storagePath: 'tenant/x.png' }];
  assert.throws(() => validatePlan(bad), /bad avatar path/);
});

test('one Q-id, two files: upload and credit name the same file (Macau Q14773)', () => {
  const pd = (artist) => ({ LicenseShortName: { value: 'Public domain' }, Artist: { value: artist } });
  const rows = [
    { okey: 'city-macau', type: 'city' }, // listed first, but the country decides
    { okey: 'country-mo', type: 'country' },
  ];
  const picks = new Map([
    ['city-macau', { qid: 'Q14773', file: 'Emblem of Macau.svg', storagePath: 'general/wikimedia/Q14773.svg' }],
    ['country-mo', { qid: 'Q14773', file: 'Flag of Macau.svg', storagePath: 'general/wikimedia/Q14773.svg' }],
  ]);
  const svgs = new Map([
    ['Emblem of Macau.svg', { svgPath: '/e.svg', sha256: 'e' }],
    ['Flag of Macau.svg', { svgPath: '/f.svg', sha256: 'f' }],
  ]);
  const meta = new Map([['Emblem of Macau.svg', pd('Emblem author')], ['Flag of Macau.svg', pd('Flag author')]]);
  const { uploads, credits, perRow, finalPicks } = assembleAvatars(rows, picks, svgs, meta);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].file, 'Flag of Macau.svg');
  assert.equal(uploads[0].sha256, 'f');
  assert.equal(credits.Q14773.author, 'Flag author');
  assert.match(credits.Q14773.source, /Flag_of_Macau\.svg$/);
  assert.deepEqual(perRow.map((r) => r.file), ['Flag of Macau.svg', 'Flag of Macau.svg']);
  assert.equal(finalPicks.length, 2);
  // the order of the rows does not change the decision
  assert.equal(assembleAvatars([...rows].reverse(), picks, svgs, meta).uploads[0].file, 'Flag of Macau.svg');
  // an unusable file does not decide; the next row's usable one does, for every row of that Q-id
  const onlyEmblem = new Map([['Emblem of Macau.svg', svgs.get('Emblem of Macau.svg')]]);
  const r2 = assembleAvatars(rows, picks, onlyEmblem, meta);
  assert.equal(r2.uploads[0].file, 'Emblem of Macau.svg');
  assert.equal(r2.credits.Q14773.author, 'Emblem author');
  assert.equal(r2.finalPicks.length, 2);
  assert.deepEqual(wikimediaDecisions([], () => true), new Map());
});
