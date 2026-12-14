import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REFERENCE_FIELDS,
  applyPlan,
  buildRowIndex,
  candidateNames,
  haversineKm,
  matchTenantPlace,
  normalizePlaceText,
  planAdoptions as planAdoptionsFull,
  planDiff,
  resolveExisting,
  droppedSharedTags,
  keptSharedTags,
  sharedDoc,
} from './match.logic.mjs';

/** The entries of a default (unconfirmed) plan. */
const planAdoptions = (...args) => planAdoptionsFull(...args).entries;
const here = dirname(fileURLToPath(import.meta.url));

// ---- shared rows (hand-written, shaped like build.logic.mjs output) -----------------------------------------------
const row = (okey, type, parentKey, name, extra = {}) => ({
  okey, type, parentKey, name, address: '', aliases: [], properties: [], index: `n:${name} a:`, ...extra,
});
const p = (key, value) => ({ key, value: String(value) });

const ROWS = [
  row('cc-ch', 'country', '', 'Switzerland'),
  row('rg-ch-zh', 'region', 'cc-ch', 'Zürich', { aliases: ['Zurich'] }),
  row('ch-261', 'city', 'rg-ch-zh', 'Zürich', { aliases: ['Zurich'], latitude: 47.3769, longitude: 8.5417, properties: [p('bfsNr', 261), p('canton', 'ZH'), p('geonameid', 2657896)] }),
  row('ch-158', 'city', 'rg-ch-zh', 'Stäfa', { latitude: 47.2406, longitude: 8.7229, properties: [p('bfsNr', 158), p('canton', 'ZH')] }),
  row('chl-158-uerikon', 'locality', 'ch-158', 'Uerikon', { latitude: 47.2406, longitude: 8.7229, properties: [p('bfsNr', 9999), p('canton', 'ZH')] }),
  row('ch-6007', 'city', 'rg-ch-vs', 'Naters', { latitude: 46.3256, longitude: 7.9899, properties: [p('bfsNr', 6007), p('canton', 'VS')] }),
  row('ch-3338', 'city', 'rg-ch-sg', 'Rapperswil-Jona', { latitude: 47.2266, longitude: 8.8184, properties: [p('bfsNr', 3338), p('canton', 'SG')] }),
  row('chl-3338-rapperswil', 'locality', 'ch-3338', 'Rapperswil', { latitude: 47.2266, longitude: 8.8184, properties: [p('bfsNr', 3337), p('canton', 'SG')] }),
  row('ch-3506', 'city', 'rg-ch-gr', 'Flims', { latitude: 46.8355, longitude: 9.2850, properties: [p('bfsNr', 3506), p('canton', 'GR')] }),
  row('chl-3506-fidaz', 'locality', 'ch-3506', 'Fidaz', { latitude: 46.8355, longitude: 9.2850, properties: [p('canton', 'GR')] }),
  row('li-7001', 'city', 'cc-li', 'Vaduz', { latitude: 47.1406, longitude: 9.5222, properties: [p('liNr', 7001)] }),
  row('de-11000000', 'city', 'rg-de-16', 'Berlin', { latitude: 52.52, longitude: 13.405, properties: [p('ags', '11000000'), p('geonameid', 2950159)] }),
  row('gn-2643743', 'city', 'rg-gb-eng', 'London', { aliases: ['Londres'], latitude: 51.5085, longitude: -0.1257, properties: [p('geonameid', 2643743)] }),
  row('gn-1', 'city', 'rg-gb-eng', 'Slough', { latitude: 51.51, longitude: -0.59, properties: [p('geonameid', 1)] }),
];
const idx = buildRowIndex(ROWS);

// ---- tenant docs ------------------------------------------------------------------------------------------------------
const tenant = (okey, name, extra = {}) => ({
  okey, name, type: 'city', tenants: ['bka'], properties: [], parentKey: '', latitude: 0, longitude: 0, isArchived: false, tags: '@tag.diary', notes: 'hello', ...extra,
});

// ---- helpers ------------------------------------------------------------------------------------------------------------
test('normalizePlaceText: parity with place-index.util.ts', () => {
  assert.equal(normalizePlaceText('Zürich'), 'zurich');
  assert.equal(normalizePlaceText('Zuerich'), 'zurich');
  assert.equal(normalizePlaceText('Küsnacht (ZH)'), 'kusnacht');
  assert.equal(normalizePlaceText('Straße'), 'strasse');
  assert.equal(normalizePlaceText('Łódź'), 'lodz');
  assert.equal(normalizePlaceText('København Ø'), 'kobenhavn o'); // ø -> o
  assert.equal(normalizePlaceText("Saint-Jean d'Acre"), 'saint jean d acre');
});

test('normalizePlaceText: matches the TypeScript source, rule for rule', () => {
  const src = readFileSync(join(here, '../../libs/geo/location/util/src/lib/place-index.util.ts'), 'utf8');
  const body = src.slice(src.indexOf('export function normalizePlaceText'));
  for (const rule of ['ß', 'æ', 'œ', 'ø', 'ł', 'đ', 'ı']) assert.ok(body.includes(rule), `the TS function folds ${rule}`);
  assert.ok(body.includes(".replace(/ue/g, 'u')"));
});

test('«b.» is not folded into «bei»', () => {
  assert.notEqual(normalizePlaceText('Bleiken b. Oberdiessbach'), normalizePlaceText('Bleiken bei Oberdiessbach'));
});

test('haversineKm: Zürich - Stäfa about 19 km', () => {
  const d = haversineKm(47.3769, 8.5417, 47.2406, 8.7229);
  assert.ok(d > 18 && d < 21, String(d));
  assert.equal(haversineKm(1, 2, 1, 2), 0);
});

test('candidateNames strips country and canton suffix', () => {
  assert.deepEqual(candidateNames('Zurich, Switzerland').includes('zurich'), true);
  assert.deepEqual(candidateNames('Winterthur ZH').includes('winterthur'), true);
});

// ---- 7.1 matching ----------------------------------------------------------------------------------------------------
test('Belalp (bfsNr 6007) is no locality: parent-only to ch-6007', () => {
  const m = matchTenantPlace(tenant('belalp', 'Belalp', { properties: [p('bfsNr', 6007)], latitude: 46.4, longitude: 8.0 }), idx);
  assert.deepEqual(m, { action: 'parent-only', parentKey: 'ch-6007' });
});

test('Fidaz adopts its locality (bfsNr of the municipality, a number)', () => {
  const m = matchTenantPlace(tenant('fidaz', 'Fidaz, Switzerland', { properties: [{ key: 'bfsNr', value: 3506 }] }), idx);
  assert.deepEqual(m, { action: 'adopt', sharedOkey: 'chl-3506-fidaz' });
});

test('«Zurich, Switzerland» with bfsNr 261 adopts ch-261', () => {
  const m = matchTenantPlace(tenant('z', 'Zurich, Switzerland', { properties: [p('bfsNr', '261')] }), idx);
  assert.deepEqual(m, { action: 'adopt', sharedOkey: 'ch-261' });
});

test('«Rapperswil» adopts the locality of Rapperswil-Jona (by former bfsNr, by municipality, by distance)', () => {
  const byOld = matchTenantPlace(tenant('r', 'Rapperswil', { properties: [p('bfsNr', 3337)] }), idx);
  assert.deepEqual(byOld, { action: 'adopt', sharedOkey: 'chl-3338-rapperswil' });
  const byMuni = matchTenantPlace(tenant('r', 'Rapperswil', { properties: [p('bfsNr', 3338)] }), idx);
  assert.deepEqual(byMuni, { action: 'adopt', sharedOkey: 'chl-3338-rapperswil' });
  const byPoint = matchTenantPlace(tenant('r', 'Rapperswil', { latitude: 47.23, longitude: 8.82 }), idx);
  assert.deepEqual(byPoint, { action: 'adopt', sharedOkey: 'chl-3338-rapperswil' });
});

test('Liechtenstein: bfsNr 7001 finds li-7001', () => {
  const m = matchTenantPlace(tenant('v', 'Vaduz', { properties: [p('bfsNr', 7001)] }), idx);
  assert.deepEqual(m, { action: 'adopt', sharedOkey: 'li-7001' });
});

test('DE: ags and name', () => {
  const m = matchTenantPlace(tenant('b', 'Berlin', { properties: [p('ags', '11000000')] }), idx);
  assert.deepEqual(m, { action: 'adopt', sharedOkey: 'de-11000000' });
});

test('world: name and 15 km adopt, further away or another name does not', () => {
  assert.deepEqual(matchTenantPlace(tenant('l', 'London, United Kingdom', { latitude: 51.52, longitude: -0.1 }), idx), { action: 'adopt', sharedOkey: 'gn-2643743' });
  assert.deepEqual(matchTenantPlace(tenant('l', 'Londres', { latitude: 51.52, longitude: -0.1 }), idx), { action: 'adopt', sharedOkey: 'gn-2643743' });
  // a London 40 km away is not that London; the nearest city within 15 km does not exist either
  assert.deepEqual(matchTenantPlace(tenant('l', 'London', { latitude: 51.9, longitude: -0.1 }), idx), { action: 'leave', reason: 'no-match' });
});

test('a tenant place near a shared city, another name: parent-only to the nearest city', () => {
  const m = matchTenantPlace(tenant('boat', 'Bootshaus', { latitude: 47.38, longitude: 8.55 }), idx);
  assert.deepEqual(m, { action: 'parent-only', parentKey: 'ch-261' });
});

test('a bfsNr that is not digits never becomes a key', () => {
  assert.equal(matchTenantPlace(tenant('x', 'Atlantis', { properties: [p('bfsNr', 'NaN')] }), idx).action, 'leave');
  assert.equal(matchTenantPlace(tenant('x', 'Rapperswil', { properties: [p('bfsNr', 'abc')] }), idx).action, 'leave');
});

test('archived, addresses and places without id or point are left', () => {
  assert.equal(matchTenantPlace(tenant('x', 'Zürich', { isArchived: true, properties: [p('bfsNr', 261)] }), idx).action, 'leave');
  assert.deepEqual(matchTenantPlace(tenant('x', 'Zürich', { type: 'address', properties: [p('bfsNr', 261)] }), idx), { action: 'leave', reason: 'address' });
  assert.equal(matchTenantPlace(tenant('x', 'Atlantis'), idx).action, 'leave');
});

// ---- 7.2 / 7.4 plan -------------------------------------------------------------------------------------------------
const BKA = tenant('bka-staefa', 'Stäfa, Switzerland', { properties: [p('bfsNr', 158)], tenants: ['bka'], latitude: 47.24, longitude: 8.72 });
const ELAB = tenant('elab-city-158', 'Stäfa', { properties: [{ key: 'bfsNr', value: 158 }], tenants: ['elab'] });
const REFS = new Map([['bka-staefa', 3], ['elab-city-158', 1]]);

test('bka Stäfa (3 refs) is adopted, elab elab-city-158 (1 ref) merged into it', () => {
  const plan = planAdoptions([ELAB, BKA], ROWS, REFS);
  const adopt = plan.find((e) => e.action === 'adopt' && e.rowOkey === 'ch-158');
  const merge = plan.find((e) => e.action === 'merge');
  assert.equal(adopt.okey, 'bka-staefa');
  assert.equal(adopt.doc.okey, 'bka-staefa');
  assert.deepEqual(adopt.doc.tenants, ['system']);
  assert.equal(adopt.doc.tags, '');
  assert.equal(adopt.doc.notes, '');
  assert.equal(adopt.doc.name, 'Stäfa');
  assert.equal(merge.okey, 'elab-city-158');
  assert.equal(merge.into, 'bka-staefa');
});

test('a tie on references is decided the same way whatever the input order', () => {
  const refs = new Map([['bka-staefa', 2], ['elab-city-158', 2]]);
  const a = planAdoptions([ELAB, BKA], ROWS, refs);
  const b = planAdoptions([BKA, ELAB], ROWS, refs);
  assert.deepEqual(a, b);
  assert.equal(a.find((e) => e.action === 'adopt').okey, 'bka-staefa');
});

test('a merge lists every reference rewrite, as data, inside the merged doc tenants', () => {
  const merge = planAdoptions([ELAB, BKA], ROWS, REFS).find((e) => e.action === 'merge');
  assert.equal(merge.references.length, REFERENCE_FIELDS.length);
  for (const r of merge.references) {
    const prefix = REFERENCE_FIELDS.find((f) => f.collection === r.collection && f.path === r.field).prefix ?? '';
    assert.equal(r.oldKey, `${prefix}elab-city-158`);
    assert.equal(r.newKey, `${prefix}bka-staefa`);
    assert.deepEqual(r.tenants, ['elab']);
    assert.ok(r.collection && r.field && r.kind);
  }
  assert.ok(merge.references.some((r) => r.collection === 'diaries' && r.field === 'locations'));
  assert.ok(merge.references.some((r) => r.collection === 'diaries' && r.field === 'albumKeys' && r.oldKey === 'location.elab-city-158'));
});

test('adoption rewrites the parentKey of the children to the tenant okey', () => {
  const plan = planAdoptions([ELAB, BKA], ROWS, REFS);
  const { rows, adopted } = applyPlan(ROWS, plan);
  assert.deepEqual(adopted, ['bka-staefa']);
  assert.equal(rows.find((r) => r.okey === 'chl-158-uerikon').parentKey, 'bka-staefa');
  assert.ok(!rows.some((r) => r.okey === 'ch-158' || r.okey === 'bka-staefa'));
  // an adopted locality's own parent follows an adopted municipality
  const plan2 = planAdoptions([BKA, tenant('uer', 'Uerikon', { properties: [p('bfsNr', 158)] })], ROWS, new Map([['bka-staefa', 1]]));
  const loc = plan2.find((e) => e.rowOkey === 'chl-158-uerikon');
  assert.equal(loc.doc.parentKey, 'bka-staefa');
});

test('parent-only entries carry the final parent okey; leave entries are listed; archived docs are ignored', () => {
  const belalp = tenant('belalp', 'Belalp', { properties: [p('bfsNr', 6007)] });
  const stafaChild = tenant('boat', 'Bootshaus', { latitude: 47.24, longitude: 8.72 });
  const atlantis = tenant('atl', 'Atlantis');
  const archived = tenant('old', 'Stäfa', { properties: [p('bfsNr', 158)], isArchived: true });
  const plan = planAdoptions([belalp, stafaChild, atlantis, archived, BKA], ROWS, REFS);
  assert.deepEqual(plan.find((e) => e.okey === 'belalp'), { action: 'parent-only', okey: 'belalp', parentKey: 'ch-6007', tenants: ['bka'] });
  assert.equal(plan.find((e) => e.okey === 'boat').parentKey, 'bka-staefa'); // Stäfa was adopted: link to the tenant okey
  assert.equal(plan.find((e) => e.okey === 'atl').action, 'leave');
  assert.ok(!plan.some((e) => e.okey === 'old'));
});

test('a tenant doc whose okey is the okey of another row is not adopted', () => {
  const t = tenant('ch-261', 'Stäfa', { properties: [p('bfsNr', 158)] });
  const plan = planAdoptions([t], ROWS, new Map());
  assert.deepEqual(plan, [{ action: 'leave', okey: 'ch-261', reason: 'okey-is-another-row' }]);
});

test('REFERENCE_FIELDS covers the brief plus the fields the grep found', () => {
  const has = (collection, path) => REFERENCE_FIELDS.some((f) => f.collection === collection && f.path === path);
  for (const [c, f] of [['diaries', 'locations'], ['trips', 'locations'], ['calevents', 'locations'], ['pages', 'locationKey'],
    ['sections', 'properties.locationKey'], ['sections', 'properties.locationKeys'], ['sections', 'properties.centerLocationKey'],
    ['sections', 'properties.favoriteLocationKeys'], ['sections', 'properties.compareKeys'], ['docs', 'locationKey'],
    ['prospects', 'locationKey'], ['addresses', 'locationKey'],
    ['meetings', 'locations'], ['sections', 'properties.destinationKey'], ['sections', 'properties.sourceKey'],
    ['sections', 'properties.zoom.locationKey'], ['diaryAlbums', 'ref.key']]) {
    assert.ok(has(c, f), `${c}.${f}`);
  }
});

// ---- the diff and stability --------------------------------------------------------------------------------------
const writeOut = (plan, applied, diff) => [
  ...plan.filter((e) => e.action === 'adopt').map((e) => e.doc),
  ...diff.creates.map((r) => ({ ...r, tenants: ['system'], tags: '', notes: '', isArchived: false })),
];

test('planDiff: creates, updates, unchanged', () => {
  const doc = { ...ROWS[3], tenants: ['system'], tags: '', notes: '', isArchived: false };
  const rows = [ROWS[3], ROWS[5], { ...ROWS[2] }];
  const existing = [doc, { ...ROWS[2], tenants: ['system'], tags: '', notes: '', isArchived: false, name: 'Zurich' }];
  const d = planDiff(rows, existing);
  assert.deepEqual(d.unchanged, ['ch-158']);
  assert.deepEqual(d.creates.map((r) => r.okey), ['ch-6007']);
  assert.deepEqual(d.updates.map((u) => [u.okey, u.changes]), [['ch-261', ['name']]]);
});

test('planDiff: a doc with tags, a tenant, or archived is an update', () => {
  const doc = { ...ROWS[3], tenants: ['bka'], tags: '@tag.diary', notes: '', isArchived: true };
  const d = planDiff([ROWS[3]], [doc]);
  assert.deepEqual(d.updates[0].changes, ['tenants', 'tags', 'isArchived']);
});

test('planDiff: properties compare as strings and ignore order', () => {
  const doc = { ...ROWS[2], tenants: ['system'], tags: '', notes: '', isArchived: false, properties: [...ROWS[2].properties].reverse().map((q) => ({ key: q.key, value: Number(q.value) || q.value })) };
  assert.deepEqual(planDiff([ROWS[2]], [doc]).unchanged, ['ch-261']);
});

test('a plan against its own written output: zero creates, adopts and merges', () => {
  const tenants = [ELAB, BKA, tenant('fidaz', 'Fidaz', { properties: [p('bfsNr', 3506)] }), tenant('belalp', 'Belalp', { properties: [p('bfsNr', 6007)] })];
  const refs = new Map([...REFS, ['fidaz', 2]]);
  const plan1 = planAdoptions(tenants, ROWS, refs);
  const applied = applyPlan(ROWS, plan1);
  const diff1 = planDiff(applied.rows, []);
  assert.ok(plan1.some((e) => e.action === 'adopt') && plan1.some((e) => e.action === 'merge'));
  const written = writeOut(plan1, applied, diff1);
  // what the first run left in Firestore: shared docs, the duplicate archived, the parent-only doc re-linked
  const afterTenants = [
    { ...ELAB, isArchived: true },
    ...tenants.filter((t) => t.okey === 'belalp').map((t) => ({ ...t, parentKey: 'ch-6007' })),
  ];
  const plan2 = planAdoptions(afterTenants, ROWS, refs, written);
  assert.deepEqual(plan2.filter((e) => ['adopt', 'merge', 'parent-only'].includes(e.action)), []);
  const diff2 = planDiff(applyPlan(ROWS, plan2, written).rows, written);
  assert.equal(diff2.creates.length, 0);
  assert.equal(diff2.updates.length, 0);
  // the original okeys of the adopted places are not written a second time
  assert.ok(!diff2.creates.some((r) => r.okey === 'ch-158' || r.okey === 'chl-3506-fidaz'));
});

test('re-run where the children of an adopted doc now point at the tenant okey', () => {
  const plan1 = planAdoptions([BKA], ROWS, REFS);
  const applied = applyPlan(ROWS, plan1);
  const written = [...plan1.filter((e) => e.action === 'adopt').map((e) => e.doc), ...planDiff(applied.rows, []).creates.map((r) => ({ ...r, tenants: ['system'], tags: '', notes: '', isArchived: false }))];
  assert.equal(written.find((d) => d.okey === 'chl-158-uerikon').parentKey, 'bka-staefa');
  // run 2 sees the raw rows (parentKey ch-158) and the written docs (parentKey bka-staefa): unchanged
  const diff = planDiff(ROWS, written);
  assert.equal(diff.creates.length, 0);
  assert.equal(diff.updates.length, 0);
  assert.ok(diff.unchanged.includes('chl-158-uerikon'));
});

test('re-run with stale tenant input still never merges the shared doc into itself', () => {
  const plan1 = planAdoptions([BKA], ROWS, REFS);
  const written = plan1.filter((e) => e.action === 'adopt').map((e) => e.doc);
  const plan2 = planAdoptions([BKA], ROWS, REFS, written); // bka-staefa still listed as a tenant doc
  assert.deepEqual(plan2.filter((e) => e.action === 'adopt' || e.action === 'merge'), []);
});

test('a second tenant creating the same place later merges into the existing shared doc', () => {
  const written = [sharedOf('ch-158')];
  const late = tenant('kring-staefa', 'Stäfa', { properties: [p('bfsNr', 158)], tenants: ['kring'] });
  const plan = planAdoptions([late], ROWS, new Map([['kring-staefa', 5]]), written);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].action, 'merge');
  assert.equal(plan[0].into, 'ch-158');
});

function sharedOf(okey) {
  return { ...ROWS.find((r) => r.okey === okey), tenants: ['system'], tags: '', notes: '', isArchived: false };
}

test('resolveExisting: a locality is found by name under its resolved parent', () => {
  const written = [{ ...sharedOf('ch-158'), okey: 'bka-staefa' }, { ...sharedOf('chl-158-uerikon'), parentKey: 'bka-staefa' }];
  const map = resolveExisting(ROWS, written);
  assert.equal(map.get('ch-158'), 'bka-staefa');
  assert.equal(map.get('chl-158-uerikon'), 'chl-158-uerikon');
});

// ---- fix round 1: every tenant type ---------------------------------------------------------------------------------
test('a mountain Belalp with bfsNr 6007 is parent-only to ch-6007', () => {
  const m = matchTenantPlace(tenant('belalp', 'Belalp', { type: 'mountain', properties: [p('bfsNr', 6007)] }), idx);
  assert.deepEqual(m, { action: 'parent-only', parentKey: 'ch-6007' });
});

test('a mountain hut 1 km from Stäfa links to the adopted Stäfa okey', () => {
  const hut = tenant('hut', 'Hütte', { type: 'mountain', latitude: 47.249, longitude: 8.7229 });
  const plan = planAdoptions([hut, BKA], ROWS, REFS);
  assert.deepEqual(plan.find((e) => e.okey === 'hut'), { action: 'parent-only', okey: 'hut', parentKey: 'bka-staefa', tenants: ['bka'] });
});

test('a geomarker «Stäfa, Switzerland» with bfsNr 158 is a proposed adopt, or a proposed merge', () => {
  const g = tenant('geo-staefa', 'Stäfa, Switzerland', { type: 'geomarker', properties: [p('bfsNr', 158)] });
  assert.deepEqual(matchTenantPlace(g, idx), { action: 'adopt', sharedOkey: 'ch-158', proposed: true });
  const alone = planAdoptionsFull([g], ROWS, new Map(), [], { confirmProposed: true }).entries;
  assert.equal(alone[0].action, 'adopt');
  assert.equal(alone[0].proposed, true);
  const both = planAdoptionsFull([BKA, g], ROWS, REFS, [], { confirmProposed: true }).entries;
  const adopt = both.find((e) => e.action === 'adopt');
  assert.equal(adopt.okey, 'bka-staefa');
  assert.equal(adopt.proposed, undefined); // a confirmed match outranks a proposal
  const merge = both.find((e) => e.action === 'merge');
  assert.equal(merge.okey, 'geo-staefa');
  assert.equal(merge.proposed, true);
});

test('every unmatched tenant doc is listed as leave with a reason; skipped docs are only counted', () => {
  const docs = [tenant('atl', 'Atlantis', { type: 'geomarker' }), tenant('adr', 'Weg 1', { type: 'address' }),
    tenant('old', 'Stäfa', { isArchived: true }), tenant('sh', 'Zürich', { tenants: ['system'] })];
  const plan = planAdoptionsFull(docs, ROWS, new Map());
  assert.deepEqual(plan.entries, [{ action: 'leave', okey: 'adr', reason: 'address' }, { action: 'leave', okey: 'atl', reason: 'no-match' }]);
  assert.deepEqual(plan.skipped, { archived: 1, shared: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(plan)).skipped, { archived: 1, shared: 1 }); // survives JSON
});

test('list rewrites carry dedupe; a late merge into a list that holds the new key gives one entry', () => {
  const merge = planAdoptions([ELAB, BKA], ROWS, REFS).find((e) => e.action === 'merge');
  for (const r of merge.references) assert.equal(r.dedupe === true, r.kind === 'string-list' || r.kind === 'avatar-list', r.field);
  assert.ok(merge.references.filter((r) => r.dedupe).length >= 6);
  // the rewrite as Task 14 applies it: replace the old key, then drop repeated keys
  const apply = (list, r) => [...new Set(list.map((k) => (k === r.oldKey ? r.newKey : k)))];
  const r = merge.references.find((x) => x.field === 'properties.compareKeys');
  assert.deepEqual(apply(['elab-city-158', 'bka-staefa', 'x'], r), ['bka-staefa', 'x']);
});

test('diaryAlbums is a doc-id rewrite for location albums; locations.parentKey is covered; no aliases on the doc', () => {
  const merge = planAdoptions([ELAB, BKA], ROWS, REFS).find((e) => e.action === 'merge');
  const album = merge.references.find((r) => r.collection === 'diaryAlbums');
  assert.equal(album.kind, 'doc-id');
  assert.deepEqual(album.where, { kind: 'location' });
  assert.match(album.rule, /combine/);
  assert.ok(merge.references.some((r) => r.collection === 'locations' && r.field === 'parentKey'));
  assert.equal('aliases' in planAdoptions([BKA], ROWS, REFS).find((e) => e.action === 'adopt').doc, false);
});

// ---- fix round 2: proposals are never applied unconfirmed --------------------------------------------------------------
const GEO = tenant('geo-staefa', 'Stäfa, Switzerland', { type: 'geomarker', properties: [p('bfsNr', 158)] });
const HUT = tenant('hut', 'Hütte', { type: 'mountain', latitude: 47.249, longitude: 8.7229 });

test('by default a proposal is only listed: ch-158 stays a plain row, the hut parents to it', () => {
  const full = planAdoptionsFull([GEO, HUT], ROWS, new Map([['geo-staefa', 4]]));
  assert.equal(full.confirmProposed, false);
  assert.deepEqual(full.entries.find((e) => e.okey === 'geo-staefa'), { action: 'proposal', proposedAction: 'adopt', okey: 'geo-staefa', sharedOkey: 'ch-158', tenants: ['bka'], refCount: 4 });
  assert.equal(full.entries.find((e) => e.okey === 'hut').parentKey, 'ch-158');
  assert.ok(!full.entries.some((e) => e.action === 'adopt' || e.action === 'merge'));
  const applied = applyPlan(ROWS, full);
  assert.ok(applied.rows.some((r) => r.okey === 'ch-158'));
  assert.equal(applied.rows.find((r) => r.okey === 'chl-158-uerikon').parentKey, 'ch-158');
});

test('a proposal beside a confirmed adopt is listed as a merge proposal', () => {
  const full = planAdoptionsFull([BKA, GEO], ROWS, REFS);
  assert.equal(full.entries.find((e) => e.action === 'proposal').proposedAction, 'merge');
  assert.equal(full.entries.find((e) => e.action === 'adopt').okey, 'bka-staefa');
});

test('with confirmProposed the proposal is adopted and the hut parents to its okey', () => {
  const full = planAdoptionsFull([GEO, HUT], ROWS, new Map(), [], { confirmProposed: true });
  const adopt = full.entries.find((e) => e.action === 'adopt');
  assert.equal(adopt.okey, 'geo-staefa');
  assert.equal(adopt.proposed, true);
  assert.equal(full.entries.find((e) => e.okey === 'hut').parentKey, 'geo-staefa');
  assert.equal(applyPlan(ROWS, full).rows.find((r) => r.okey === 'chl-158-uerikon').parentKey, 'geo-staefa');
});

test('applyPlan and planDiff throw on a proposed entry of an unconfirmed plan', () => {
  const hand = [{ action: 'adopt', proposed: true, rowOkey: 'ch-158', okey: 'geo-staefa', tenants: ['bka'], refCount: 1, doc: {} }];
  assert.throws(() => applyPlan(ROWS, hand), /proposed entry geo-staefa/);
  assert.throws(() => applyPlan(ROWS, { entries: hand, confirmProposed: false }), /without confirmProposed/);
  assert.throws(() => planDiff(ROWS, [], hand), /without confirmProposed/);
  assert.doesNotThrow(() => applyPlan(ROWS, { entries: hand, confirmProposed: true }));
});

test('the plan result survives JSON', () => {
  const full = planAdoptionsFull([GEO, tenant('old', 'x', { isArchived: true })], ROWS, new Map());
  const back = JSON.parse(JSON.stringify(full));
  assert.deepEqual(back, full);
  assert.deepEqual(back.skipped, { archived: 1, shared: 0 });
});

// ---- final review C2: adoption keeps @tag.weather -------------------------------------------------------------------

test('C2: keptSharedTags keeps only @tag.weather; droppedSharedTags lists the rest', () => {
  assert.equal(keptSharedTags('@tag.diary, @tag.weather'), '@tag.weather');
  assert.equal(keptSharedTags('@tag.diary'), '');
  assert.equal(keptSharedTags(undefined, '', '@tag.weather'), '@tag.weather');
  assert.equal(keptSharedTags('weather'), '', 'the bare word is no tag');
  assert.equal(droppedSharedTags('@tag.diary, @tag.weather,@tag.test'), '@tag.diary, @tag.test');
  assert.equal(sharedDoc({ ...ROWS[3], tags: '@tag.weather,@tag.diary' }).tags, '@tag.weather');
  assert.equal(sharedDoc(ROWS[3]).tags, '');
});

test('C2: an adopted doc keeps @tag.weather (also when only the merged duplicate had it) and drops the other tags and the notes', () => {
  const bka = { ...BKA, tags: '@tag.diary, @tag.weather' };
  let adopt = planAdoptions([ELAB, bka], ROWS, REFS).find((e) => e.action === 'adopt' && e.rowOkey === 'ch-158');
  assert.equal(adopt.doc.tags, '@tag.weather');
  assert.equal(adopt.doc.notes, '');
  adopt = planAdoptions([{ ...ELAB, tags: '@tag.weather' }, BKA], ROWS, REFS).find((e) => e.action === 'adopt' && e.rowOkey === 'ch-158');
  assert.equal(adopt.okey, 'bka-staefa');
  assert.equal(adopt.doc.tags, '@tag.weather');
});

test('C2: planDiff leaves a shared doc tagged @tag.weather unchanged and an update keeps the tag', () => {
  const doc = { ...ROWS[3], tenants: ['system'], tags: '@tag.weather', notes: '', isArchived: false };
  assert.deepEqual(planDiff([ROWS[3]], [doc]).updates, []);
  const d = planDiff([ROWS[3]], [{ ...doc, tags: '@tag.weather,@tag.diary', name: 'Old' }]);
  assert.deepEqual(d.updates[0].changes, ['name', 'tags']);
  assert.equal(sharedDoc(d.updates[0].row).tags, '@tag.weather');
});
