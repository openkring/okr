/**
 * ONE-TIME DATA CHANGE — «Mein Kalender» for every calendar tenant (2026-12-09).
 *
 * `my-calendar` was catalogued on 2026-12-02 (`calevent` block, child of `calendar-tasks-menu`), but
 * its live doc `menuItems/4hal0lhuo4bw3inbyqn8` kept the tenants of the old scs-only row
 * (`scs`, `bka`, `okr`). The shared `calendar-tasks-menu` lists the child for `la21staefa` and `sc7`
 * too, so their accordion rendered the yellow «Missing: my-calendar» placeholder (gate 1, menu skill).
 *
 *   1. `my-calendar`: every tenant with `calevent` enabled joins `tenants[]`.
 *   2. Tenants whose calendar row sits elsewhere get the child placed right before `calevent-all`
 *      (catalogue order): the kring fork `calendar-tasks-menu_kring`, the roots `main_bkg`, `main_elab`.
 *      `kwa` and `p13` have no calendar row in their menu at all: the doc is shared with them, the
 *      placement stays their own decision (menu editor).
 *   3. `main_la21staefa`: «Termine und Aufgaben» moves right before «Personen und Organisationen».
 *
 * Usage:
 *   node scripts/share-my-calendar-menu.mjs            # dry run
 *   node scripts/share-my-calendar-menu.mjs --apply
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { assertMenuLabelsLive } from './lib/menu-labels.mjs';

const NAME = 'my-calendar';
const ANCHOR = 'calevent-all';
const PLACE_IN = ['calendar-tasks-menu_kring', 'main_bkg', 'main_elab'];
const REORDER = { root: 'main_la21staefa', move: 'calendar-tasks-menu', before: 'subjects-menu' };

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  const log = (verb, msg) => console.log(`  ${(apply ? verb : 'would ' + verb).padEnd(16)} ${msg}`);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'}\n`);

  const cfg = await db.collection('app-config').get();
  const tenants = cfg.docs
    .filter(d => Array.isArray(d.data().enabledFeatures) && d.data().enabledFeatures.includes('calevent'))
    .map(d => d.id);
  await assertMenuLabelsLive(['@item.my-calendar'], tenants, { apply });

  // 1. the shared doc
  const snap = await db.collection('menuItems').where('name', '==', NAME).where('isArchived', '==', false).get();
  if (snap.size !== 1) throw new Error(`${snap.size} live docs named ${NAME} — refusing`);
  const doc = snap.docs[0];
  const missing = tenants.filter(t => !(doc.data().tenants ?? []).includes(t));
  if (missing.length) {
    if (apply) await doc.ref.update({ tenants: FieldValue.arrayUnion(...missing) });
    log('add tenants', `menuItems/${doc.id} + ${missing.join(', ')}`);
  } else console.log(`  ok               menuItems/${doc.id} tenants`);

  // 2. place the child before calevent-all
  for (const id of PLACE_IN) {
    const ref = db.collection('menuItems').doc(id);
    const items = [...((await ref.get()).data()?.menuItems ?? [])];
    if (items.includes(NAME)) { console.log(`  ok               menuItems/${id}`); continue; }
    const at = items.indexOf(ANCHOR);
    if (at < 0) throw new Error(`menuItems/${id} has no ${ANCHOR} — refusing`);
    items.splice(at, 0, NAME);
    if (apply) await ref.update({ menuItems: items });
    log('insert', `menuItems/${id} ${NAME} at #${at}`);
  }

  // 3. la21staefa root order
  const rootRef = db.collection('menuItems').doc(REORDER.root);
  const root = [...((await rootRef.get()).data()?.menuItems ?? [])];
  if (!root.includes(REORDER.move) || !root.includes(REORDER.before)) throw new Error(`${REORDER.root}: rows missing — refusing`);
  if (root.indexOf(REORDER.move) === root.indexOf(REORDER.before) - 1) {
    console.log(`  ok               menuItems/${REORDER.root} order`);
  } else {
    const next = root.filter(k => k !== REORDER.move);
    next.splice(next.indexOf(REORDER.before), 0, REORDER.move);
    if (apply) await rootRef.update({ menuItems: next });
    log('reorder', `menuItems/${REORDER.root} ${REORDER.move} before ${REORDER.before}`);
  }
}

main().then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
