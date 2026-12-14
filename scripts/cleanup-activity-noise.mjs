#!/usr/bin/env node
/**
 * Removes two kinds of audit noise from Firestore (database audit 2026-12-14).
 *
 *   1. comments on activities: the automatic «erstellt» comment that FirestoreService.createModel
 *      wrote on every activity entry (parentKey `activities.<okey>`). Nobody can see them: no page
 *      opens comments on an activity. 33'727 documents, 43% of `comments`. Since 2026-12-14
 *      ActivityService.log no longer writes them.
 *   2. the activities of one bulk import: `--burst-tenant=<id> --burst-day=<yyyyMMdd>` deletes
 *      that tenant's per-document entries (scopes in BURST_SCOPES, actions create/update) of that
 *      day. In bka the vCard import of 2026-11-15 wrote 25'072 of them. Imports now log one
 *      `vcard/import` entry per run (ActivityService.duringBulkImport).
 *
 * The persons, addresses and other documents the import created are NOT touched, and neither are
 * the comments on them.
 *
 * ═══════════════════════════════════════════════════════════════════════════════════════
 * SAFETY
 * ═══════════════════════════════════════════════════════════════════════════════════════
 *   Dry run by DEFAULT: counts and a breakdown only. `--write` must be explicit.
 *   With --write, every document is first appended to a JSONL backup (`--backup=<file>`, default
 *   ~/activity-noise-backup-<yyyymmdd>.jsonl) before its batch is deleted.
 *   It prints counts and scope/action names only — never payloads or author names.
 *
 * Usage:
 *   node scripts/cleanup-activity-noise.mjs                                   # dry run, comments only
 *   node scripts/cleanup-activity-noise.mjs --burst-tenant=bka --burst-day=20261115
 *   node scripts/cleanup-activity-noise.mjs --burst-tenant=bka --burst-day=20261115 --write
 *   node scripts/cleanup-activity-noise.mjs --skip-comments --burst-tenant=bka --burst-day=20261115 --write
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? '';
const has = (name) => args.includes(`--${name}`);

const WRITE = has('write');
const SKIP_COMMENTS = has('skip-comments');
const BURST_TENANT = flag('burst-tenant');
const BURST_DAY = flag('burst-day');
const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const BACKUP = flag('backup') || path.join(os.homedir(), `activity-noise-backup-${today}.jsonl`);

/** Per-document entries an import writes; everything else that day (logins, games, …) stays. */
const BURST_SCOPES = ['address', 'person', 'org', 'workrel', 'personalrel'];
const BURST_ACTIONS = ['create', 'update'];
const PAGE = 400;

if ((BURST_TENANT && !/^\d{8}$/.test(BURST_DAY)) || (!BURST_TENANT && BURST_DAY)) {
  console.error('--burst-tenant and --burst-day=<yyyyMMdd> go together.');
  process.exit(2);
}

if (getApps().length === 0) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

/** Backs up and deletes one page of documents; returns how many it deleted. */
async function removeAll(docs, label) {
  if (!WRITE || docs.length === 0) return 0;
  appendFileSync(BACKUP, docs.map((d) => JSON.stringify({ path: d.ref.path, data: d.data() })).join('\n') + '\n');
  const batch = db.batch();
  docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  process.stdout.write(`\r  ${label}: deleted so far …`);
  return docs.length;
}

async function cleanActivityComments() {
  // parentKey range 'activities.' … 'activities/' = every key with the prefix (single-field index)
  const base = db.collection('comments').where('parentKey', '>=', 'activities.').where('parentKey', '<', 'activities/');
  const total = (await base.count().get()).data().count;
  console.log(`comments on activities: ${total}`);
  if (!WRITE) return;
  let deleted = 0;
  for (;;) {
    const snap = await base.limit(PAGE).get();   // re-query from the start: the deleted ones are gone
    if (snap.empty) break;
    deleted += await removeAll(snap.docs, 'comments');
  }
  console.log(`\r  comments: deleted ${deleted}            `);
}

async function cleanBurst() {
  const from = `${BURST_DAY}000000`;
  const to = `${BURST_DAY}235959`;
  // the (tenants, isArchived, timestamp DESC) index the activity list uses; archived entries stay
  const snap = await db.collection('activities')
    .where('tenants', 'array-contains', BURST_TENANT)
    .where('isArchived', '==', false)
    .where('timestamp', '>=', from).where('timestamp', '<=', to)
    .orderBy('timestamp', 'desc')
    .get();
  const hits = snap.docs.filter((d) => BURST_SCOPES.includes(d.get('scope')) && BURST_ACTIONS.includes(d.get('action')));
  const breakdown = {};
  for (const d of hits) breakdown[`${d.get('scope')}/${d.get('action')}`] = (breakdown[`${d.get('scope')}/${d.get('action')}`] ?? 0) + 1;
  console.log(`activities of ${BURST_TENANT} on ${BURST_DAY}: ${snap.size}, of which import entries: ${hits.length}`);
  console.log(`  ${JSON.stringify(breakdown)}`);
  console.log(`  kept (other scopes/actions): ${snap.size - hits.length}`);
  if (!WRITE) return;
  let deleted = 0;
  for (let i = 0; i < hits.length; i += PAGE) deleted += await removeAll(hits.slice(i, i + PAGE), 'activities');
  console.log(`\r  activities: deleted ${deleted}            `);
}

console.log(WRITE ? `WRITE mode — backup: ${BACKUP}` : 'DRY RUN — nothing is deleted (pass --write)');
if (!SKIP_COMMENTS) await cleanActivityComments();
if (BURST_TENANT) await cleanBurst();
process.exit(0);
