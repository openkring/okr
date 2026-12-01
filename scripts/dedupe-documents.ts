/**
 * CLEAN-UP of duplicate documents («Doubletten») in `docs`, one tenant at a time. For every set of documents with the
 * same tenants, file name and size whose files in Storage have the same md5, one version is kept and every reference to
 * the others — keys, `document.<key>`, download urls, storage paths (also url-encoded, also inside html) in EVERY
 * collection of the tenant — is redirected to it. The kept version takes over the folders and tags of the others; the
 * others are archived (`isArchived: true`). No Storage file is deleted.
 *
 *   --tenant=<id> --out=<dir>     dry run (default, READ ONLY): writes plan.json and report.md to <dir>
 *   --apply --plan=<file>         carries out the plan; saves a backup of every touched record first
 *   --undo --backup=<file>        puts the records back, only those still exactly as the apply left them
 *
 * Kept: a doc keyed by its own SHA-256 (what every current upload gets), else the most referenced, else the oldest.
 * Never merged: files not in the default bucket (private videos: their path is their access), groups with a hand-made key (see `isSafeKey`), shared docs
 * whose tenants differ. Each record is written in a transaction that re-reads it and must be unchanged since the dry run.
 *
 * NOT TO BE RUN with --apply without the owner's go-ahead. 5 writes per second.
 * Exit code: 0 = all done, 2 = records were skipped, 1 = an error.
 *
 * Usage:
 *   pnpm exec esbuild scripts/dedupe-documents.ts --bundle --platform=node --packages=external \
 *     --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/dedupe-documents.cjs
 *   node dist/scripts/dedupe-documents.cjs --tenant=scs --out=<dir outside the repo>
 *
 * Tests: scripts/dedupe-documents.logic.test.ts
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, GeoPoint, getFirestore, Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import {
  DOCUMENT_COLLECTIONS, buildRewrites, combineRewrites, decodeValue, encodeValue, formatSize, groupDuplicates,
  exitCodeOf, isSafeKey, makeReferenceProbe, mergeIntoKeeper, pickKeeper, updateTimeOf, rewriteRecord, splitByContent, type RefCounts, type Rewrites, type StoredDoc,
} from './dedupe-documents.logic';

import { assertPrivate } from './migrate-article-blocks.private';

const PROJECT_ID = 'bkaiser-org';
const DEFAULT_BUCKET = 'bkaiser-org.appspot.com';
const DOCS = 'docs';
const PAUSE_MS = 200; // 5 writes per second
const PAGE = 500;

interface PlannedDoc { okey: string; fullPath: string; url: string; updateTime: string }
interface PlannedGroup { fileName: string; size: number; keeper: PlannedDoc; losers: PlannedDoc[] }
interface PlannedWrite { collection: string; id: string; updateTime: string; changes: number }
interface Plan { projectId: string; tenantId: string; groups: PlannedGroup[]; writes: PlannedWrite[] }
interface Saved { collection: string; id: string; data: unknown }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const decode = (v: unknown): DocumentData => decodeValue(v, { timestamp: (s, ns) => new Timestamp(s, ns), geoPoint: (la, lo) => new GeoPoint(la, lo) }) as DocumentData;

function write(path: string, content: string, flag: 'w' | 'wx' = 'w'): void {
  assertPrivate(dirname(path), [basename(path)]);
  writeFileSync(path, content, { mode: 0o600, flag });
  console.log(`wrote ${path}`);
}

/** Every record of the tenant, collection by collection (top-level collections with a `tenants` array only). */
async function* tenantRecords(db: Firestore, tenantId: string): AsyncGenerator<{ collection: string; id: string; data: DocumentData; updateTime: string }> {
  for (const col of await db.listCollections()) {
    let last: string | undefined;
    for (;;) {
      let q = col.where('tenants', 'array-contains', tenantId).orderBy(FieldPath.documentId()).limit(PAGE);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      for (const d of snap.docs) yield { collection: col.id, id: d.id, data: d.data(), updateTime: updateTimeOf(d.updateTime) };
      if (snap.size < PAGE) break;
      last = snap.docs[snap.size - 1].id;
    }
  }
}

/**
 * md5 of a file in the DEFAULT bucket; undefined when it is not there. The private bucket (album and chat videos) is
 * left out on purpose: its paths carry the access (a chat room, a learning room), so merging two of its files would
 * show one room's video in another room.
 */
async function md5Of(fullPath: string): Promise<string | undefined> {
  try {
    const [meta] = await getStorage().bucket(DEFAULT_BUCKET).file(fullPath).getMetadata();
    return meta.md5Hash || undefined;
  } catch {
    return undefined;
  }
}

async function dryRun(db: Firestore, tenantId: string, out: string): Promise<void> {
  const dir = resolve(out);
  assertPrivate(dir, ['plan.json', 'report.md']);
  mkdirSync(dir, { recursive: true });

  // 1. candidate groups by tenants + name + size
  const docsSnap = await db.collection(DOCS).where('tenants', 'array-contains', tenantId).get();
  const updateTimes = new Map(docsSnap.docs.map((d) => [d.id, updateTimeOf(d.updateTime)]));
  const allDocs: StoredDoc[] = docsSnap.docs.map((d) => ({ ...d.data(), okey: d.id }));
  const byName = groupDuplicates(allDocs, tenantId);
  console.log(`${allDocs.length} documents, ${byName.length} groups with the same name and size`);

  // 2. split by content (md5 in Storage); leave out what cannot be verified or safely rewritten
  const md5 = new Map<string, string | undefined>();
  for (const d of byName.flatMap((g) => g.docs)) md5.set(str(d.fullPath), await md5Of(str(d.fullPath)));
  const notes: string[] = [];
  const groups = byName.flatMap((g) => {
    const { groups: same, unverified } = splitByContent(g, md5);
    for (const u of unverified) notes.push(`- not in the default Storage bucket (private or missing), left alone: \`${u.okey}\` ${str(u.fullPath)}`);
    if (same.length === 0 && unverified.length < g.docs.length) notes.push(`- same name and size, different content: ${g.fileName} (${formatSize(g.size)})`);
    return same.filter((s) => {
      const unsafe = s.docs.filter((d) => !isSafeKey(d.okey));
      if (unsafe.length > 0) notes.push(`- hand-made key, left alone: ${s.fileName} (${unsafe.map((d) => d.okey).join(', ')})`);
      return unsafe.length === 0;
    });
  });
  const candidates = groups.flatMap((g) => g.docs);
  const groupDocKeys = new Set(candidates.map((d) => d.okey));

  // 3. one pass over the tenant: count references per candidate, keep the referencing records
  const refs: RefCounts = { byKey: new Map(), byPath: new Map() };
  const referencing: { collection: string; id: string; data: DocumentData; updateTime: string }[] = [];
  const probe = makeReferenceProbe(candidates);
  let scanned = 0;
  for await (const rec of tenantRecords(db, tenantId)) {
    scanned++;
    if (rec.collection === DOCS && groupDocKeys.has(rec.id)) continue; // the group members themselves: see apply
    const found = probe(rec.data, DOCUMENT_COLLECTIONS.has(rec.collection));
    if (found.byKey.size === 0 && found.byPath.size === 0) continue;
    found.byKey.forEach((k) => refs.byKey.set(k, (refs.byKey.get(k) ?? 0) + 1));
    found.byPath.forEach((k) => refs.byPath.set(k, (refs.byPath.get(k) ?? 0) + 1));
    referencing.push(rec);
  }
  console.log(`${scanned} records of tenant ${tenantId} scanned, ${referencing.length} refer to a duplicate`);

  // 4. keeper per group, then the combined rewrite of every referencing record
  const planned: PlannedGroup[] = groups.map((g) => {
    const keeper = pickKeeper(g.docs, refs);
    const p = (d: StoredDoc): PlannedDoc => ({ okey: d.okey, fullPath: str(d.fullPath), url: str(d.url), updateTime: updateTimes.get(d.okey) ?? '' });
    return { fileName: g.fileName, size: g.size, keeper: p(keeper), losers: g.docs.filter((d) => d !== keeper).map(p) };
  });
  const rewrites = rewritesOf(planned);
  const writes: PlannedWrite[] = referencing
    .map((rec) => ({ rec, changes: rewriteRecord(rec.data, rewrites, DOCUMENT_COLLECTIONS.has(rec.collection)).changes }))
    .filter(({ changes }) => changes > 0)
    .map(({ rec, changes }) => ({ collection: rec.collection, id: rec.id, updateTime: rec.updateTime, changes }));

  const plan: Plan = { projectId: PROJECT_ID, tenantId, groups: planned, writes };
  write(join(dir, 'plan.json'), JSON.stringify(plan, null, 1));
  write(join(dir, 'report.md'), report(plan, refs, notes));
  const losers = planned.reduce((n, g) => n + g.losers.length, 0);
  console.log(`${planned.length} groups: ${losers} documents to archive, ${writes.length} records to rewrite. Dry run — nothing written.`);
}

function rewritesOf(groups: PlannedGroup[]): Rewrites {
  return combineRewrites(groups.map((g) => buildRewrites(g.keeper, g.losers)));
}

function report(plan: Plan, refs: RefCounts, notes: string[]): string {
  const lines = [`# Doubletten — tenant ${plan.tenantId}`, '', `${plan.groups.length} groups, ${plan.writes.length} records to rewrite.`, ''];
  for (const g of plan.groups) {
    lines.push(`## ${g.fileName} · ${formatSize(g.size)} · ${g.losers.length + 1}×`, '');
    for (const d of [g.keeper, ...g.losers]) {
      lines.push(`- ${d === g.keeper ? '**keep**' : 'archive'} \`${d.okey}\` ${d.fullPath} (by key ${refs.byKey.get(d.okey) ?? 0}, by path ${refs.byPath.get(d.okey) ?? 0})`);
    }
    lines.push('');
  }
  const byCollection = new Map<string, number>();
  plan.writes.forEach((w) => byCollection.set(w.collection, (byCollection.get(w.collection) ?? 0) + 1));
  lines.push('## Records to rewrite', '', ...[...byCollection].map(([c, n]) => `- ${c}: ${n}`), '');
  if (notes.length > 0) lines.push('## Left alone', '', ...notes, '');
  return lines.join('\n');
}

/** Runs the writes one by one; `one` answers why a record was skipped. */
async function each<T>(items: T[], label: (item: T) => string, one: (item: T) => Promise<string | undefined>): Promise<void> {
  const skipped: [string, string][] = [];
  let written = 0;
  try {
    for (const item of items) {
      const skip = await one(item);
      if (skip) skipped.push([label(item), skip]);
      else written++;
      await sleep(PAUSE_MS);
    }
  } finally {
    for (const [key, reason] of skipped) console.log(`  SKIP ${key}: ${reason}`);
    console.log(`Written: ${written}, skipped: ${skipped.length}, of ${items.length}`);
  }
  process.exitCode = exitCodeOf(skipped);
}

/** What the apply writes to one group member: the keeper gets folders and tags, a loser is archived. */
function memberPatch(group: PlannedGroup, id: string, live: Map<string, DocumentData>): DocumentData | undefined {
  if (id !== group.keeper.okey) return { isArchived: true };
  const asDoc = (p: PlannedDoc): StoredDoc => ({ ...live.get(p.okey), okey: p.okey });
  const merged = mergeIntoKeeper(asDoc(group.keeper), group.losers.map(asDoc));
  return { folderKeys: merged.folderKeys, tags: merged.tags };
}

async function apply(db: Firestore, planFile: string): Promise<void> {
  const plan = JSON.parse(readFileSync(planFile, 'utf8')) as Plan;
  if (plan.projectId !== PROJECT_ID || !Array.isArray(plan.groups) || !Array.isArray(plan.writes)) throw new Error('this is not a plan of this script');
  if (plan.groups.length === 0) return console.log('nothing to do');
  const dir = dirname(resolve(planFile));
  const rewrites = rewritesOf(plan.groups);

  // backup of every record that will be touched, before the first write
  const members = plan.groups.flatMap((g) => [g.keeper, ...g.losers].map((d) => ({ group: g, doc: d })));
  const refs = [...plan.writes.map((w) => db.collection(w.collection).doc(w.id)), ...members.map((m) => db.collection(DOCS).doc(m.doc.okey))];
  const snaps = [];
  for (let i = 0; i < refs.length; i += 300) snaps.push(...await db.getAll(...refs.slice(i, i + 300)));
  const backup: Saved[] = snaps.filter((s) => s.exists).map((s) => ({ collection: s.ref.parent.id, id: s.id, data: encodeValue(s.data()) }));
  write(join(dir, `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(backup, null, 1), 'wx');
  const live = new Map(snaps.filter((s) => s.ref.parent.id === DOCS).map((s) => [s.id, s.data() ?? {}]));

  console.log('Rewriting references …');
  await each(plan.writes, (w) => `${w.collection}/${w.id}`, (w) => db.runTransaction(async (tx) => {
    const ref = db.collection(w.collection).doc(w.id);
    const snap = await tx.get(ref);
    if (!snap.exists || !snap.updateTime) return 'missing';
    if (updateTimeOf(snap.updateTime) !== w.updateTime) return 'changed-since-dry-run';
    const { record, changes } = rewriteRecord(snap.data() ?? {}, rewrites, DOCUMENT_COLLECTIONS.has(w.collection));
    if (changes === 0) return 'nothing-to-rewrite';
    tx.set(ref, record);
    return undefined;
  }));
  const rewriteExit = process.exitCode;

  console.log('Merging and archiving the duplicates …');
  await each(members, (m) => `${DOCS}/${m.doc.okey}`, (m) => db.runTransaction(async (tx) => {
    const ref = db.collection(DOCS).doc(m.doc.okey);
    const snap = await tx.get(ref);
    if (!snap.exists || !snap.updateTime) return 'missing';
    if (updateTimeOf(snap.updateTime) !== m.doc.updateTime) return 'changed-since-dry-run';
    const patch = memberPatch(m.group, m.doc.okey, live);
    if (patch) tx.update(ref, patch);
    return undefined;
  }));
  if (rewriteExit) process.exitCode = rewriteExit;
}

async function undo(db: Firestore, backupFile: string): Promise<void> {
  const saved = JSON.parse(readFileSync(backupFile, 'utf8')) as Saved[];
  const planFile = join(dirname(resolve(backupFile)), 'plan.json');
  const plan = JSON.parse(readFileSync(planFile, 'utf8')) as Plan;
  const rewrites = rewritesOf(plan.groups);
  const groupOf = new Map(plan.groups.flatMap((g) => [g.keeper, ...g.losers].map((d) => [d.okey, g] as const)));
  const before = new Map(saved.filter((s) => s.collection === DOCS).map((s) => [s.id, decode(s.data)]));

  await each(saved, (s) => `${s.collection}/${s.id}`, (s) => db.runTransaction(async (tx) => {
    const ref = db.collection(s.collection).doc(s.id);
    const snap = await tx.get(ref);
    if (!snap.exists) return 'missing';
    const original = decode(s.data);
    // what the apply left: the member patch for a group member, the rewrite for everything else
    const group = s.collection === DOCS ? groupOf.get(s.id) : undefined;
    const expected = group
      ? { ...original, ...memberPatch(group, s.id, before) }
      : rewriteRecord(original, rewrites, DOCUMENT_COLLECTIONS.has(s.collection)).record;
    if (JSON.stringify(encodeValue(sortKeys(snap.data()))) !== JSON.stringify(encodeValue(sortKeys(expected)))) return 'changed-since-apply';
    tx.set(ref, original);
    return undefined;
  }));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]));
  }
  return value;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const value = (name: string): string | undefined => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const known = argv.every((a) => a === '--apply' || a === '--undo' || /^--(tenant|out|plan|backup)=.+$/.test(a));
  const [tenant, out, plan, backup] = [value('tenant'), value('out'), value('plan'), value('backup')];
  const wanted = [argv.length === 2 && tenant && out, argv.length === 2 && argv.includes('--apply') && plan, argv.length === 2 && argv.includes('--undo') && backup];
  if (!known || !wanted.some(Boolean)) throw new Error('give --tenant=<id> --out=<dir>, or --apply --plan=<file>, or --undo --backup=<file>');
  if (!getApps().length) initializeApp({ projectId: PROJECT_ID, storageBucket: DEFAULT_BUCKET });
  const db = getFirestore();
  if (tenant && out) await dryRun(db, tenant, out);
  else if (plan) await apply(db, plan);
  else if (backup) await undo(db, backup);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
