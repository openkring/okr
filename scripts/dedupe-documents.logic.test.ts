// pnpm exec esbuild scripts/dedupe-documents.logic.test.ts --bundle --platform=node --packages=external \
//   --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/dedupe-documents.logic.test.cjs
// node --test dist/scripts/dedupe-documents.logic.test.cjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildRewrites, combineRewrites, decodeValue, encodeValue, groupDuplicates, isCandidate, isSafeKey, mergeIntoKeeper, pickKeeper, makeReferenceProbe, replaceBounded, rewriteRecord,
  splitByContent, type StoredDoc,
} from './dedupe-documents.logic';

const HASH = 'a'.repeat(64);
const doc = (okey: string, fullPath: string, rest: Partial<StoredDoc> = {}): StoredDoc =>
  ({ okey, tenants: ['scs'], isArchived: false, fullPath, url: `https://dl/${encodeURIComponent(fullPath)}?token=${okey}`, size: 100, source: 'storage', ...rest });

const K = doc(HASH, 'tenant/scs/document/a.pdf', { hash: HASH, folderKeys: ['f1'], tags: '@tag.x' });
const L = doc('loserKey00000000001', 'tenant/scs/old/a.pdf', { folderKeys: ['f2', 'f1'], tags: '@tag.y, @tag.x' });

test('only stored, non-archived files with a size are candidates', () => {
  assert.ok(isCandidate(K));
  assert.equal(isCandidate({ ...K, isArchived: true }), false);
  assert.equal(isCandidate({ ...K, source: 'external' }), false);
  assert.equal(isCandidate({ ...K, size: 0 }), false);
  assert.equal(isCandidate({ ...K, fullPath: 'https://x/a.pdf' }), false);
  assert.equal(isCandidate({ ...K, fullPath: '' }), false);
});

test('duplicates share tenants, file name and size', () => {
  const other = doc('x'.repeat(20), 'tenant/scs/b/a.pdf', { size: 101 });
  const shared = doc('y'.repeat(20), 'tenant/scs/c/a.pdf', { tenants: ['scs', 'kring'] });
  const foreign = doc('z'.repeat(20), 'tenant/p13/a.pdf', { tenants: ['p13'] });
  const groups = groupDuplicates([K, L, other, shared, foreign], 'scs');
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].docs.map((d) => d.okey), [K.okey, L.okey]);
  assert.equal(groups[0].fileName, 'a.pdf');
});

test('a group is split by content; unreadable files are never merged', () => {
  const M = doc('m'.repeat(20), 'tenant/scs/m/a.pdf');
  const N = doc('n'.repeat(20), 'tenant/scs/n/a.pdf');
  const md5 = new Map<string, string | undefined>([[str(K.fullPath), 'h1'], [str(L.fullPath), 'h1'], [str(M.fullPath), 'h2'], [str(N.fullPath), undefined]]);
  const { groups, unverified } = splitByContent({ fileName: 'a.pdf', size: 100, tenants: ['scs'], docs: [K, L, M, N] }, md5);
  assert.deepEqual(groups.map((g) => g.docs.map((d) => d.okey)), [[K.okey, L.okey]]);
  assert.deepEqual(unverified.map((d) => d.okey), [N.okey]);
});

test('kept: referenced by key, then content-keyed, then referenced by path, then the oldest', () => {
  const none = new Map<string, number>();
  const refs = (byKey: [string, number][], byPath: [string, number][] = []) => ({ byKey: new Map(byKey), byPath: new Map(byPath) });
  assert.equal(pickKeeper([K, L], refs([[L.okey, 1]])).okey, L.okey);
  assert.equal(pickKeeper([L, K], refs([], [[L.okey, 9]])).okey, K.okey);
  const A = doc('a'.repeat(20), 'p/a.pdf', { dateOfDocCreation: '20200101' });
  const B = doc('b'.repeat(20), 'p/a.pdf', { dateOfDocCreation: '20190101' });
  assert.equal(pickKeeper([A, B], refs([], [[A.okey, 2]])).okey, A.okey);
  assert.equal(pickKeeper([A, B], { byKey: none, byPath: none }).okey, B.okey);
  assert.equal(pickKeeper([A, { ...B, dateOfDocCreation: '' }], { byKey: none, byPath: none }).okey, A.okey);
});

test('hand-made keys are not safe to rewrite tenant-wide', () => {
  assert.ok(isSafeKey('loserKey00000000001'));
  assert.ok(isSafeKey(HASH));
  assert.equal(isSafeKey('logo'), false);
});

test('a path is replaced only as a whole file name', () => {
  assert.deepEqual(replaceBounded('x/old/a.pdf?w=1', 'old/a.pdf', 'new/a.pdf'), ['x/new/a.pdf?w=1', 1]);
  assert.deepEqual(replaceBounded('x/old/a.pdf.bak', 'old/a.pdf', 'new/a.pdf'), ['x/old/a.pdf.bak', 0]);
  assert.deepEqual(replaceBounded('x/bold/a.pdf', 'old/a.pdf', 'new/a.pdf'), ['x/bold/a.pdf', 0]);
  assert.deepEqual(replaceBounded('<img src="old/a.pdf"><img src="old/a.pdf">', 'old/a.pdf', 'N'), ['<img src="N"><img src="N">', 2]);
});

test('every kind of reference is rewritten, deep, and the input stays untouched', () => {
  const rewrites = buildRewrites(K, [L]);
  const section = {
    tenants: ['scs'],
    properties: {
      image: { url: L.fullPath, documentKey: L.okey, label: 'a' },
      images: [{ url: `https://img.imgix.net/${str(L.fullPath)}?w=200` }],
      video: { documentKey: L.okey },
    },
    content: { htmlContent: `<a href="${str(L.url)}">a</a>` },
    parentKey: `document.${L.okey}`,
    attachmentKeys: [L.okey, K.okey, 'other'],
    count: 3,
  };
  const copy = structuredClone(section);
  const { record, changes } = rewriteRecord(section, rewrites, false);
  assert.deepEqual(section, copy);
  assert.deepEqual(record, {
    tenants: ['scs'],
    properties: {
      image: { url: K.fullPath, documentKey: K.okey, label: 'a' },
      images: [{ url: `https://img.imgix.net/${str(K.fullPath)}?w=200` }],
      video: { documentKey: K.okey },
    },
    content: { htmlContent: `<a href="${str(K.url)}">a</a>` },
    parentKey: `document.${K.okey}`,
    attachmentKeys: [K.okey, 'other'],
    count: 3,
  });
  assert.equal(changes, 7);
});

test('a bare encoded path (no full url) is rewritten too', () => {
  const { record } = rewriteRecord({ u: `https://x/o/${encodeURIComponent(str(L.fullPath))}?alt=media` }, buildRewrites(K, [L]), false);
  assert.deepEqual(record, { u: `https://x/o/${encodeURIComponent(str(K.fullPath))}?alt=media` });
});

test('a document record keeps its own file, but its links to a loser are redirected', () => {
  const third = { fullPath: L.fullPath, url: L.url, priorVersionKey: L.okey };
  assert.deepEqual(rewriteRecord(third, buildRewrites(K, [L]), true).record, { fullPath: L.fullPath, url: L.url, priorVersionKey: K.okey });
});

test('a loser path inside the keeper path is not used for rewriting', () => {
  const inner = doc('i'.repeat(20), 'a.pdf');
  const rewrites = buildRewrites(K, [inner]);
  assert.equal(rewrites.substrings.some(([from]) => from === 'a.pdf'), false);
});

test('the keeper takes over folders and tags', () => {
  assert.deepEqual(mergeIntoKeeper(K, [L]), { folderKeys: ['f1', 'f2'], tags: '@tag.x,@tag.y' });
});

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

test('references are counted per candidate', () => {
  const record = { a: { documentKey: L.okey }, html: `<img src="${str(K.fullPath)}">` };
  const probe = makeReferenceProbe([K, L]);
  const sets = (r: { byKey: Set<string>; byPath: Set<string> }) => ({ byKey: [...r.byKey].sort(), byPath: [...r.byPath].sort() });
  assert.deepEqual(sets(probe(record, false)), { byKey: [L.okey], byPath: [K.okey] });
  assert.deepEqual(sets(probe({ fullPath: K.fullPath }, true)), { byKey: [], byPath: [] });
  assert.deepEqual(sets(probe({ u: `https://img.imgix.net/${str(L.fullPath)}?w=1`, v: str(K.url) }, false)), { byKey: [], byPath: [K.okey, L.okey].sort() });
  assert.deepEqual(sets(probe({ p: `document.${L.okey}` }, false)), { byKey: [L.okey], byPath: [] });
  assert.deepEqual(sets(probe({ p: 'x/old/a.pdf.bak', q: 'nothing' }, false)), { byKey: [], byPath: [] });
});

test('two groups are rewritten in one pass', () => {
  const K2 = doc('k'.repeat(20), 'tenant/scs/document/b.pdf');
  const L2 = doc('l'.repeat(20), 'tenant/scs/old/b.pdf');
  const r = combineRewrites([buildRewrites(K, [L]), buildRewrites(K2, [L2])]);
  assert.deepEqual(rewriteRecord({ x: [L.okey, L2.okey] }, r, false).record, { x: [K.okey, K2.okey] });
});

test('backups keep Timestamps and GeoPoints and refuse anything else', () => {
  class Ts { constructor(public seconds: number, public nanoseconds: number) {} toDate(): Date { return new Date(this.seconds * 1000); } }
  class Geo { constructor(public latitude: number, public longitude: number) {} }
  const data = { a: new Ts(5, 6), b: [{ g: new Geo(1, 2) }], c: 'x' };
  const json = JSON.parse(JSON.stringify(encodeValue(data)));
  assert.deepEqual(json, { a: { __ts: [5, 6] }, b: [{ g: { __geo: [1, 2] } }], c: 'x' });
  const back = decodeValue(json, { timestamp: (s, ns) => new Ts(s, ns), geoPoint: (la, lo) => new Geo(la, lo) });
  assert.deepEqual(back, data);
  class Ref { path = 'x/y'; }
  assert.throws(() => encodeValue({ r: new Ref() }));
});
