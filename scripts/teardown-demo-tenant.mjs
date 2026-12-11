/**
 * Deletes ONLY documents carrying a given `seedBatch` marker — the sibling of
 * scripts/seed-demo-tenant.mjs. Deletes by marker, never by tenant: `okr` already holds
 * real shared content (pages, sections, menuItems, categories) that pre-dates the demo
 * seed and that a tenant-scoped delete would destroy.
 *
 * Safety rails (non-negotiable, see task-B2-brief.md):
 *  1. Tenant lock — refuses to run unless the first argument is exactly `okr`.
 *  2. Marker required — the seedBatch marker is a mandatory second argument. No default,
 *     no "delete everything" path.
 *  3. Storage objects are NEVER deleted (only Firestore docs). For the `avatars` collection the
 *     script reports which objects the batch's docs reference and which of those are also
 *     referenced by an avatars doc outside the batch (spec M6).
 *  4. `--dry-run` prints intended delete counts without deleting anything.
 *
 * Usage:
 *   node scripts/teardown-demo-tenant.mjs okr perf-demo-2026-08-28 --dry-run
 *   node scripts/teardown-demo-tenant.mjs okr perf-demo-2026-08-28
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TENANT = process.argv[2];
if (TENANT !== 'okr') {
  console.error(`Refusing to operate on tenant "${TENANT}". These scripts only ever touch tenant "okr".`);
  process.exit(1);
}

const MARKER = process.argv[3];
if (!MARKER || MARKER.startsWith('--')) {
  console.error('Usage: node scripts/teardown-demo-tenant.mjs okr <seedBatch> [--dry-run]');
  console.error('The seedBatch marker is required — there is no default and no "delete everything" path.');
  process.exit(1);
}

const DRY_RUN = process.argv.includes('--dry-run');

// `--only <collection>` restricts the teardown to a single collection. Added for the
// 2026-08-28 incident cleanup: the seeded `memberships` and `groups` fired
// onMembershipWritten / onGroupPostPolicyWritten (today onMembershipDocWritten /
// onGroupDocWritten), which created accounts and rooms on the live Matrix homeserver.
// Those two collections must be removed on their own — memberships
// FIRST, so the sync can still resolve each room while its group document still exists —
// while the rest of the seeded data stays in place for the performance measurement.
const onlyIdx = process.argv.indexOf('--only');
const ONLY = onlyIdx !== -1 ? process.argv[onlyIdx + 1] : undefined;
if (onlyIdx !== -1 && (!ONLY || ONLY.startsWith('--'))) {
  console.error('--only requires a collection name, e.g. --only memberships');
  process.exit(1);
}

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const COLLECTIONS = [
  'persons', 'addresses', 'avatars', 'orgs', 'groups', 'memberships',
  'tasks', 'calevents', 'invitations', 'activities', 'comments', 'resources',
];

// Spec M6: a Storage object is only removed with its avatars doc when NO avatars doc outside
// the batch still references the same storagePath. Returns the paths that must be kept.
async function referencedOutsideBatch(paths) {
  const keep = new Set();
  const list = [...new Set(paths.filter(Boolean))];
  for (let i = 0; i < list.length; i += 30) {   // Firestore `in` allows 30 values
    const snap = await db.collection('avatars').where('storagePath', 'in', list.slice(i, i + 30)).get();
    for (const d of snap.docs) if (d.data().seedBatch !== MARKER) keep.add(d.data().storagePath);
  }
  return keep;
}

// Plan for the Storage objects behind the batch's avatars docs: `del` = referenced only by the
// batch, `keep` = also referenced by an avatars doc outside it. Read-only.
async function planAvatarStorage() {
  const snap = await db.collection('avatars').where('seedBatch', '==', MARKER).get();
  const paths = [...new Set(snap.docs.map((d) => d.data().storagePath).filter(Boolean))];
  const keep = await referencedOutsideBatch(paths);
  return { del: paths.filter((p) => !keep.has(p)), keep: paths.filter((p) => keep.has(p)) };
}

async function deleteByMarker(collectionName) {
  let total = 0;
  for (;;) {
    const snap = await db.collection(collectionName).where('seedBatch', '==', MARKER).limit(400).get();
    if (snap.empty) break;
    total += snap.size;
    if (DRY_RUN) {
      // Dry-run: count without deleting. Since nothing is removed, re-querying the same
      // page would loop forever — break after the first page and report an estimated
      // total via a count() aggregation instead.
      const countSnap = await db.collection(collectionName).where('seedBatch', '==', MARKER).count().get();
      total = countSnap.data().count;
      break;
    }
    const batch = db.batch();
    for (const doc of snap.docs) batch.delete(doc.ref);
    await batch.commit();
    console.log(`${collectionName}: deleted ${total} so far`);
  }
  return total;
}

console.log(`${DRY_RUN ? '[dry-run] ' : ''}Tearing down tenant "okr" documents with seedBatch "${MARKER}"`);
let grandTotal = 0;
const targets = ONLY ? [ONLY] : COLLECTIONS;
if (ONLY && !COLLECTIONS.includes(ONLY)) {
  console.error(`--only "${ONLY}" is not one of the seeded collections: ${COLLECTIONS.join(', ')}`);
  process.exit(1);
}
for (const collectionName of targets) {
  if (collectionName === 'avatars') {
    // Report only — Storage objects are never deleted (spec M6: skip guard, not deletion).
    const plan = await planAvatarStorage();
    console.log(`${DRY_RUN ? '[dry-run] ' : ''}avatars storage (NOT deleted): ${plan.del.length} object(s) referenced only by the batch, ${plan.keep.length} also referenced outside the batch`);
    for (const p of plan.del) console.log(`  referenced only by the batch: ${p}`);
    for (const p of plan.keep) console.log(`  referenced outside the batch: ${p}`);
  }
  const count = await deleteByMarker(collectionName);
  console.log(`${DRY_RUN ? '[dry-run] would delete' : 'deleted'} ${collectionName}: ${count}`);
  grandTotal += count;
}
console.log(`${DRY_RUN ? '[dry-run] ' : ''}Done. Total documents ${DRY_RUN ? 'that would be deleted' : 'deleted'}: ${grandTotal}`);
