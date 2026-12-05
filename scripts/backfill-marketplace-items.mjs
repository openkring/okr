/**
 * ONE-TIME DATA MIGRATION — gives every phase A marketplace listing its own item (spec 1.183 D11).
 *
 * WHY: since D11 a listing describes its object in a resource, `resources/<listing okey>` of type
 * `marketplace`, linked by `listing.resourceKey`. Phase A listings still carry the object in the legacy
 * `properties` array. The app reads those as a fallback, but editing them, the brand row and the size and
 * weight rows need the item.
 *
 * WHAT IT WRITES: for each listing without `resourceKey`
 *   1. `resources/<listing okey>`: name = title, tenants = the listing's, type `marketplace`, brand from the
 *      property named «Marke»/«Brand», every other property in `data`; archived when the listing is;
 *   2. the listing: `resourceKey = <listing okey>`, `properties` deleted.
 * A listing that already has a `resourceKey` (own item or linked club resource) is skipped, so a second run
 * changes nothing. Writes go in batches of 400 (200 listings, two writes each).
 *
 * ORDER: run --apply only after the D11 rules and functions are deployed — the old app reads both shapes,
 * the new rules accept the new one.
 *
 * Usage:
 *   node scripts/backfill-marketplace-items.mjs            # dry run (default)
 *   node scripts/backfill-marketplace-items.mjs --apply    # write
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { itemFromLegacyListing } from './backfill-marketplace-items.logic.mjs';

const apply = process.argv.includes('--apply');
const BATCH_SIZE = 400;

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();

  const snapshot = await db.collection('marketplace-listings').get();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — marketplace items · ${snapshot.size} listings in the collection\n`);

  const todo = [];
  let skipped = 0;
  for (const doc of snapshot.docs) {
    const listing = doc.data();
    const result = itemFromLegacyListing(doc.id, listing);
    if (!result) { skipped++; continue; }
    todo.push({ key: doc.id, ...result });
    const props = (listing.properties ?? []).length;
    console.log(`  ${doc.id}  ${(listing.tenants ?? []).join(',').padEnd(8)} «${listing.title ?? ''}» · brand «${result.item.brand}» · ${result.item.data.length}/${props} properties to data`);
  }
  console.log(`\n  to migrate: ${todo.length} · already linked (skipped): ${skipped}`);

  if (!apply) {
    console.log('\nRe-run with --apply to write.');
    return;
  }
  const perBatch = BATCH_SIZE / 2;
  for (let i = 0; i < todo.length; i += perBatch) {
    const batch = db.batch();
    for (const { key, item, listingPatch } of todo.slice(i, i + perBatch)) {
      batch.set(db.collection('resources').doc(key), item);
      batch.update(db.collection('marketplace-listings').doc(key), {
        resourceKey: listingPatch.resourceKey,
        ...(listingPatch.removeProperties ? { properties: FieldValue.delete() } : {}),
      });
    }
    await batch.commit();
    console.log(`  committed ${Math.min(i + perBatch, todo.length)}/${todo.length}`);
  }
  console.log(`\nmigrated: ${todo.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
