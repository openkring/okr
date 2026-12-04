/**
 * ONE-OFF MIGRATION (spec 1.192 §7.1, final review I1) — rewrites the legacy address-log rows of prospect
 * addresses in `activities` from `<addressOkey>: <channel>/<value>` (the e-mail in clear, readable by every
 * member of the tenant) to the phase-2 format `prospect.<okey>: <channel>`.
 *
 * Reads every `activities` row with scope 'address' (all tenants), looks up the address doc named by the
 * payload's leading key and rewrites the row only when that address has a `prospect.*` parentKey. Member
 * addresses, rows already in the new format and rows whose address doc is gone are left alone (the last are
 * counted; the erasure path finds them by the e-mail in their payload). Only `payload` is written (update(),
 * never set()). Idempotent. Never prints a payload — the old ones hold e-mail addresses.
 *
 * RUN ONCE, by the owner, AFTER the phase-2 functions and app release are deployed (old clients keep writing
 * the old format until they update; a later re-run picks up their rows).
 *
 * Usage:
 *   node scripts/migrate-prospect-address-activities-1192.mjs            # dry run (default, read only)
 *   node scripts/migrate-prospect-address-activities-1192.mjs --apply    # perform the writes
 *
 * Tests: node --test scripts/migrate-prospect-address-activities-1192.test.mjs
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

import { leadingKey, parseArgs, planActivities } from './migrate-prospect-address-activities-1192.logic.mjs';

const PAGE = 500;
const BATCH_SIZE = 400;
const GET_ALL_CHUNK = 300;

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply } = cli;

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

// 1. every address-log row, paged by document id
const activities = [];
let last;
for (;;) {
  let q = db.collection('activities').where('scope', '==', 'address').orderBy(FieldPath.documentId()).limit(PAGE);
  if (last) q = q.startAfter(last);
  const snap = await q.get();
  for (const d of snap.docs) activities.push({ id: d.id, payload: d.get('payload') });
  if (snap.size < PAGE) break;
  last = snap.docs[snap.size - 1].id;
}

// 2. the address docs they name
const keys = [...new Set(activities.map((a) => leadingKey(a.payload)).filter((k) => k !== '' && !k.startsWith('prospect.')))];
const addressesById = new Map();
for (let i = 0; i < keys.length; i += GET_ALL_CHUNK) {
  const refs = keys.slice(i, i + GET_ALL_CHUNK).map((k) => db.collection('addresses').doc(k));
  for (const snap of await db.getAll(...refs)) {
    if (snap.exists) addressesById.set(snap.id, { parentKey: snap.get('parentKey'), addressChannel: snap.get('addressChannel') });
  }
}

// 3. plan and report (ids and new payloads only — the new payloads hold no contact value)
const plan = planActivities(activities, addressesById);
for (const u of plan.updates) console.log(`[UPDATE] activities/${u.id} → ${u.payload}`);
console.log(`\n  address-log rows: ${activities.length} · to rewrite: ${plan.updates.length} · unchanged: ${plan.skipped} · address doc gone: ${plan.unresolved.length}`);

if (apply) {
  for (let i = 0; i < plan.updates.length; i += BATCH_SIZE) {
    const batch = db.batch();
    plan.updates.slice(i, i + BATCH_SIZE).forEach((u) => batch.update(db.collection('activities').doc(u.id), { payload: u.payload }));
    await batch.commit();
    console.log(`  committed ${Math.min(i + BATCH_SIZE, plan.updates.length)}/${plan.updates.length}`);
  }
  console.log(`\nrewritten: ${plan.updates.length}`);
} else {
  console.log('\nRe-run with --apply to write.');
}
