/**
 * ONE-TIME DATA CHANGE — the Flight Tracker menu row for every registered user (2.109, 2026-12-23).
 *
 * The catalogue and the route guard say `registered`; the live shared row still says `contentAdmin`.
 * Run it AFTER the tenants' app releases: an older app shows the row but its route still refuses members.
 * Forks that already say `registered` (bkg) are left alone.
 *
 * Usage:
 *   node scripts/open-flighttracker-menu.mjs            # dry run
 *   node scripts/open-flighttracker-menu.mjs --apply
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'}\n`);
  const snap = await db.collection('menuItems').where('url', '==', '/flighttracker').get();
  if (snap.empty) throw new Error('no menu row for /flighttracker — refusing');
  for (const doc of snap.docs) {
    const { roleNeeded, tenants } = doc.data();
    const where = `menuItems/${doc.id} (${(tenants ?? []).join(', ')})`;
    if (roleNeeded !== 'contentAdmin') { console.log(`  ok            ${where} ${roleNeeded}`); continue; }
    if (apply) await doc.ref.update({ roleNeeded: 'registered' });
    console.log(`  ${apply ? 'updated' : 'would update'}  ${where} contentAdmin → registered`);
  }
}

main().then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
