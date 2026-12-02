/**
 * ONE-TIME DATA CHANGE — one «Termine und Aufgaben» on scs (2026-12-02).
 *
 * scs had two main-menu accordions with the same label: the hand-made legacy `event-menu-scs`
 * (calevent-all, my-calendar, srv-calendar, scs-calendar) and the catalogue's
 * `calendar-tasks-menu` (scs fork `calendar-tasks-menu_scs`, roleNeeded `tester`). This script
 * keeps the catalogue one:
 *
 *   1. `calendar-tasks-menu_scs`: children set to ORDER below (the legacy rows `my-calendar`,
 *      `scs-calendar` «SCS Jahresprogramm», `srv-calendar` «SRV Jahresprogramm» move in;
 *      `my-calendar` is now catalogued, the two Jahresprogramm rows stay scs-owned), and
 *      `roleNeeded` `tester` → `registered` (the catalogue value; the legacy menu was `registered`).
 *   2. `main_scs`: `event-menu-scs` leaves the root; `calendar-tasks-menu` takes its place.
 *   3. `event-menu-scs`: archived (`isArchived: true`), not deleted.
 *
 * Usage:
 *   node scripts/consolidate-scs-calendar-menu.mjs            # dry run
 *   node scripts/consolidate-scs-calendar-menu.mjs --apply
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { assertMenuLabelsLive } from './lib/menu-labels.mjs';

const TENANT = 'scs';
const PARENT_DOC = 'calendar-tasks-menu_scs';
const PARENT = 'calendar-tasks-menu';
const LEGACY = 'event-menu-scs';
const ORDER = [
  'my-calendar', 'scs-calendar', 'srv-calendar', 'calevent-all',
  'task-my', 'task-all', 'project-all', 'invitation-all',
];

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  const log = (verb, msg) => console.log(`  ${(apply ? verb : 'would ' + verb).padEnd(14)} ${msg}`);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${TENANT}\n`);

  await assertMenuLabelsLive(['@item.calendar-tasks-menu', '@item.my-calendar'], [TENANT], { apply });

  // every child must be a live row of this tenant
  const snap = await db.collection('menuItems').where('tenants', 'array-contains', TENANT).get();
  const live = snap.docs.filter(d => d.data().isArchived !== true);
  for (const name of ORDER) {
    const n = live.filter(d => d.data().name === name).length;
    if (n !== 1) throw new Error(`${n} live docs named ${name} for ${TENANT} — refusing`);
  }

  // 1. the catalogue parent (scs fork)
  const parentRef = db.collection('menuItems').doc(PARENT_DOC);
  const parent = (await parentRef.get()).data();
  if (!parent || parent.name !== PARENT || parent.isArchived) throw new Error(`${PARENT_DOC} missing — refusing`);
  const dropped = (parent.menuItems ?? []).filter(c => !ORDER.includes(c));
  if (dropped.length) throw new Error(`${PARENT_DOC} would lose ${dropped.join(', ')} — refusing`);
  const patch = {};
  if (JSON.stringify(parent.menuItems) !== JSON.stringify(ORDER)) patch.menuItems = ORDER;
  if (parent.roleNeeded !== 'registered') patch.roleNeeded = 'registered';
  if (Object.keys(patch).length) {
    if (apply) await parentRef.update(patch);
    log('update', `menuItems/${PARENT_DOC} ${JSON.stringify(patch)}`);
  } else console.log(`  ok             menuItems/${PARENT_DOC}`);

  // 2. the root
  const rootRef = db.collection('menuItems').doc(`main_${TENANT}`);
  const root = (await rootRef.get()).data();
  const items = [...(root.menuItems ?? [])];
  const legacyAt = items.indexOf(LEGACY);
  if (legacyAt >= 0) {
    const next = items.filter(k => k !== PARENT);
    next.splice(next.indexOf(LEGACY), 1, PARENT);
    if (apply) await rootRef.update({ menuItems: next });
    log('update', `menuItems/main_${TENANT} − ${LEGACY}, ${PARENT} at #${next.indexOf(PARENT)}`);
  } else console.log(`  ok             menuItems/main_${TENANT} (no ${LEGACY})`);

  // 3. archive the legacy accordion
  const legacyRef = db.collection('menuItems').doc(LEGACY);
  const legacy = (await legacyRef.get()).data();
  if (legacy && legacy.isArchived !== true) {
    if ((legacy.tenants ?? []).some(t => t !== TENANT)) throw new Error(`${LEGACY} is shared — refusing`);
    if (apply) await legacyRef.update({ isArchived: true });
    log('archive', `menuItems/${LEGACY}`);
  } else console.log(`  ok             menuItems/${LEGACY} (archived or absent)`);
}

main().catch(err => { console.error(err.message ?? err); process.exit(1); });
