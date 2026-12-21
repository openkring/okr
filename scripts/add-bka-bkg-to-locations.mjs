/**
 * Add the tenants 'bka' and 'bkg' to every live location owned by app tenants (2026-12-21).
 * Skips 'system' and 'address-register' locations (already readable by every tenant) and archived ones.
 * Run: node scripts/add-bka-bkg-to-locations.mjs [--apply]   (dry run without --apply). Idempotent.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
const APPLY = process.argv.includes('--apply');
const ADD = ['bka', 'bkg'];
if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const snap = await db.collection('locations').get();
const todo = snap.docs.filter(d => {
  const { tenants = [], isArchived } = d.data();
  return !isArchived && !tenants.includes('system') && !tenants.includes('address-register')
    && ADD.some(t => !tenants.includes(t));
});
console.log(`${todo.length} locations to update${APPLY ? '' : ' (dry run)'}`);
if (APPLY) {
  for (let i = 0; i < todo.length; i += 400) {
    const b = db.batch();
    for (const d of todo.slice(i, i + 400)) b.update(d.ref, { tenants: FieldValue.arrayUnion(...ADD) });
    await b.commit();
  }
  console.log('done');
}
