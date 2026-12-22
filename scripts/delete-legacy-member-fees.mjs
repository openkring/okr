/**
 * ONE-OFF — deletes the retired collection `scs-memberfees` (spec 3.24, decided 2026-12-22).
 *
 * The fee rows were never migrated into `member-fees`: the owner chose to start empty and generate
 * the spring run from memberships and the fee plan (`generateFees` never reads earlier rows). The
 * invoices themselves are no longer kept in Bexio either, so the only copy of the old rows (with the
 * treasurer's notes) is the owner's Firestore export.
 *
 * PREREQUISITES
 *   Application Default Credentials for project bkaiser-org (gcloud auth application-default login)
 *   A Firestore export of `scs-memberfees` (owner) before --write.
 *
 * USAGE
 *   node scripts/delete-legacy-member-fees.mjs           # dry run: counts by tenant and state, read only
 *   node scripts/delete-legacy-member-fees.mjs --write   # delete the whole collection (and any subcollection)
 *
 * Permanent. Idempotent: a re-run after a full delete reports 0 documents.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const COLLECTION = 'scs-memberfees';
const WRITE = process.argv.slice(2).includes('--write');

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const snap = await db.collection(COLLECTION).get();
const count = (key) => snap.docs.reduce((acc, d) => {
  const v = d.get(key);
  const k = Array.isArray(v) ? v.join(',') || '(none)' : String(v ?? '(none)');
  acc[k] = (acc[k] ?? 0) + 1;
  return acc;
}, {});

console.log(`${COLLECTION}: ${snap.size} document(s)`);
if (snap.size === 0) {
  console.log('Nothing to delete.');
  process.exit(0);
}
console.log('by tenants:', count('tenants'));
console.log('by state:  ', count('state'));

if (!WRITE) {
  console.log(`\nDry run. Add --write to delete all ${snap.size} document(s) permanently (after a Firestore export).`);
  process.exit(0);
}

await db.recursiveDelete(db.collection(COLLECTION));
const left = (await db.collection(COLLECTION).limit(1).get()).size;
console.log(left ? `\n✘ Documents are still left in ${COLLECTION}; re-run.` : `\n✔ ${COLLECTION} deleted (${snap.size} document(s)).`);
process.exit(left ? 1 : 0);
