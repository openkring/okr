/**
 * ONE-TIME DATA CHANGE — the Flight Tracker (block `mobility`) for bkg only (owner ruling 2026-12-23).
 *
 * The catalogue default is `beta`: off unless `feature-rollout/mobility` names the tenant.
 *   1. `feature-rollout/mobility`: availability `beta`, `allowTenants` += bkg.
 *   2. Every other tenant's `app-config.enabledFeatures` loses `mobility`. The gate already hides the feature
 *      there; the stored id would keep adsb.lol in the tenant's processor register.
 *   3. The shared menu row asks for `registered`, like the route and bkg's fork. Hidden wherever the block is
 *      off; right for a tenant that is added later.
 *
 * Takes effect at once. Run it BEFORE the next functions deploy and app releases: without step 1 they
 * take the feature away from bkg. Idempotent. Further tenants: add them to `allowTenants` and enable
 * the block in their feature picker.
 *
 * Before a further tenant gets it, contact adsb.lol (see `_gateway/adapters/air-traffic.ts`): it was told the feature is on for bkg only.
 *
 * Usage:
 *   node scripts/restrict-flighttracker-to-bkg.mjs            # dry run, reads only
 *   node scripts/restrict-flighttracker-to-bkg.mjs --apply
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const BLOCK = 'mobility';
const TENANT = 'bkg';
const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const log = (msg) => console.log(`  ${apply ? 'done ' : 'would'}  ${msg}`);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'}\n`);

  // read everything first, so a failed read writes nothing
  const rolloutRef = db.collection('feature-rollout').doc(BLOCK);
  const [rollout, configs, rows] = await Promise.all([
    rolloutRef.get(),
    db.collection('app-config').where('enabledFeatures', 'array-contains', BLOCK).get(),
    db.collection('menuItems').where('url', '==', '/flighttracker').get(),
  ]);
  if (!configs.docs.some(d => d.id === TENANT)) throw new Error(`${TENANT} does not have ${BLOCK} enabled — refusing`);

  const batch = db.batch();
  const current = rollout.data();
  if (current?.availability === 'beta' && current.allowTenants?.includes(TENANT)) {
    console.log(`  ok     feature-rollout/${BLOCK}`);
  } else {
    batch.set(rolloutRef, {
      availability: 'beta',
      allowTenants: FieldValue.arrayUnion(TENANT),
      denyTenants: current?.denyTenants ?? [],
      reason: current?.reason || 'Flight Tracker — nur bkg (Entscheid 2026-12-23); Ausweitung = allowTenants ergänzen.',
      updatedBy: 'scripts/restrict-flighttracker-to-bkg.mjs',
      updatedAt: new Date().toISOString().slice(0, 10).replaceAll('-', ''),
    }, { merge: true });
    log(`set feature-rollout/${BLOCK}: beta, allowTenants + ${TENANT}`);
  }

  const allowed = new Set([TENANT, ...(current?.allowTenants ?? [])]);
  for (const doc of configs.docs.filter(d => !allowed.has(d.id))) {
    batch.update(doc.ref, { enabledFeatures: FieldValue.arrayRemove(BLOCK) });
    log(`remove ${BLOCK} from app-config/${doc.id}`);
  }

  for (const doc of rows.docs.filter(d => d.data().roleNeeded === 'contentAdmin')) {
    batch.update(doc.ref, { roleNeeded: 'registered' });
    log(`menuItems/${doc.id}: contentAdmin → registered`);
  }
  if (apply) await batch.commit();
}

main().then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
