/**
 * ONE-TIME DATA CHANGE — the resource type «Anlage» (2.33, clubcorner gap analysis):
 *   adds the item `{ name: 'facility', icon: 'location' }` to every live `categories` doc named `resource_type`
 *   (today one shared doc for all tenants), right before `other`.
 *
 * RUN `--apply` ONLY AFTER THE APP RELEASE that ships the `facility` labels (`@resource/feature` i18n,
 * `resource_type.facility.label`) — an older client would show the raw key in the type picker.
 *
 * Additive and reversible: nothing is deleted; an item named `facility` that already exists is left as is.
 *
 * Usage:
 *   node scripts/add-facility-resource-type.mjs            # dry run (default)
 *   node scripts/add-facility-resource-type.mjs --apply    # perform the writes
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const LIST = 'resource_type';
const ITEM = { name: 'facility', icon: 'location' };
const BEFORE = 'other';

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const docs = (await db.collection('categories').where('name', '==', LIST).get()).docs
    .filter(d => d.data().isArchived !== true);
  if (docs.length === 0) {
    console.log(`No active categories doc named '${LIST}' — nothing to do.`);
    return;
  }
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${docs.length} '${LIST}' doc(s)\n`);
  let writes = 0;
  for (const snap of docs) {
    const items = snap.data().items ?? [];
    const tenants = (snap.data().tenants ?? []).join(', ');
    if (items.some(i => i.name === ITEM.name)) {
      console.log(`  ok      categories/${snap.id} [${tenants}] — already has '${ITEM.name}'`);
      continue;
    }
    const at = items.findIndex(i => i.name === BEFORE);
    const next = at >= 0 ? [...items.slice(0, at), ITEM, ...items.slice(at)] : [...items, ITEM];
    if (apply) await snap.ref.update({ items: next });
    console.log(`  ${apply ? 'update ' : 'would update'} categories/${snap.id} [${tenants}]: add '${ITEM.name}' ${at >= 0 ? `before '${BEFORE}'` : 'at the end'}`);
    writes++;
  }
  console.log(`\n${apply ? 'writes' : 'would write'}: ${writes}`);
  if (!apply) console.log('\nRe-run with --apply to write.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
