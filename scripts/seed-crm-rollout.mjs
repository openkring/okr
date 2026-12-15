/**
 * ONE-TIME DATA SEED — `feature-rollout/crm` (spec 1.209 §4.10, final review C1).
 *
 * NO LONGER NEEDED since 2026-12-11: the `crm` block is `ga` for every tenant. Kept for reference.
 *
 * The `crm` block first shipped as `beta`. A beta block is offered only to the tenants on its own
 * rollout doc's `allowTenants`; `business` depending on `crm` does not carry it along. Without
 * this doc the release takes `/prospect` and the `prospect-all` menu row away from `kring`.
 * Run it BEFORE or together with the release that ships the `crm` block.
 *
 * IDEMPOTENT: creates the doc when missing; otherwise appends `kring` to `allowTenants` if it is
 * not there and keeps every other field. Further pilot tenants: add them in the AOC rollout editor.
 *
 * Usage:
 *   node scripts/seed-crm-rollout.mjs --dry-run   # prints, reads only (default)
 *   node scripts/seed-crm-rollout.mjs --apply     # performs the write
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { DOC_ID, parseArgs, planRollout, storeDate } from './seed-crm-rollout.logic.mjs';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(parseArgs(['--help']).error);
  process.exit(0);
}
const parsed = parseArgs(args);
if (parsed.error) {
  console.log(parsed.error);
  process.exit(1);
}
const APPLY = parsed.apply;

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const ref = db.collection('feature-rollout').doc(DOC_ID);
const snap = await ref.get();
const existing = snap.exists ? snap.data() : undefined;
console.log(`feature-rollout/${DOC_ID}: ${existing ? JSON.stringify(existing) : 'does not exist'}`);

const { write, warnings } = planRollout(existing, storeDate());
for (const w of warnings) console.log(`  WARNING: ${w}`);

if (!write) {
  console.log('>>> NOTHING TO DO — the required tenants are already allowed.');
  process.exit(0);
}
console.log(`  would ${existing ? 'merge' : 'create'}: ${JSON.stringify(write)}`);
if (APPLY) {
  await ref.set(write, { merge: true });
  console.log('>>> WRITTEN.');
} else {
  console.log('>>> DRY RUN — nothing written.');
}
