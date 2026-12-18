/**
 * ONE-TIME DATA MOVE — «Plattformkosten» from bkg's main menu into its AOC submenu (2026-12-18).
 *
 * The row `subscription-cost` was hung into `main_bkg` by scripts/seed-subscription-cost-menu.mjs. Since
 * 2026-12-18 it is a catalogue row of the `contracts` block under the shared `aoc-menu`
 * (`libs/tenant/util/src/lib/feature-blocks.ts`). bkg reads its own fork of that parent (`aoc-menu_bkg`,
 * `forkedFrom: aoc-menu`), so a picker save would never move the live row. This script does, for bkg only:
 *
 *  1. `menuItems/subscription-cost` gets the catalogue label `@item.subscription-cost` (was the lib key
 *     `@business/subscription-cost/util.title`); url/action/roleNeeded/tenants stay;
 *  2. bkg's `aoc-menu` doc lists `subscription-cost`, inserted before the closing `divider_empty`
 *     (appended when there is none); nothing else in it changes;
 *  3. `main_bkg` no longer lists `subscription-cost`; its other rows keep their order.
 *
 * Idempotent: a step already done is reported as `ok`. Lookup is by `name`, never by doc id (except the
 * root, whose id equals its name).
 *
 * RELEASE FIRST: the label is new in the menu bundle. `--apply` is refused while it is missing from bkg's
 * live bundle (`--allow-unreleased-labels` overrides).
 *
 * Usage:
 *   node scripts/move-subscription-cost-menu.mjs            # dry run (default)
 *   node scripts/move-subscription-cost-menu.mjs --apply    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { assertMenuLabelsLive } from './lib/menu-labels.mjs';

const apply = process.argv.includes('--apply');
const TENANT = 'bkg';
const ROW = 'subscription-cost';
const LABEL = '@item.subscription-cost';
const PARENT = 'aoc-menu';
const ROOT = `main_${TENANT}`;
const CLOSING_DIVIDER = 'divider_empty';

/** `children` with `name` inserted before the closing divider (appended without one). */
export function insertBeforeDivider(children, name) {
  if (children.includes(name)) return children;
  const at = children.indexOf(CLOSING_DIVIDER);
  return at < 0 ? [...children, name] : [...children.slice(0, at), name, ...children.slice(at)];
}

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  const menuItems = db.collection('menuItems');
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — move '${ROW}' from '${ROOT}' into '${PARENT}' for tenant '${TENANT}'\n`);

  await assertMenuLabelsLive([LABEL], [TENANT], { apply });

  const ofTenant = (snap) => snap.data().isArchived !== true && (snap.data().tenants ?? []).includes(TENANT);
  const rows = (await menuItems.where('name', '==', ROW).get()).docs.filter(ofTenant);
  const parents = (await menuItems.where('name', '==', PARENT).get()).docs.filter(ofTenant);
  const root = await menuItems.doc(ROOT).get();

  if (rows.length !== 1) throw new Error(`expected one active '${ROW}' doc for ${TENANT}, found ${rows.length}`);
  if (parents.length !== 1) throw new Error(`expected one active '${PARENT}' doc for ${TENANT}, found ${parents.length}`);
  if (!root.exists) throw new Error(`menuItems/${ROOT} does not exist`);

  const writes = [];

  // 1. the label
  const row = rows[0];
  if (row.data().label === LABEL) console.log(`  ok      menuItems/${row.id} — label already ${LABEL}`);
  else writes.push({ ref: row.ref, patch: { label: LABEL }, note: `label ${row.data().label} → ${LABEL}` });

  // 2. into the AOC submenu (before the root loses it: the row must never be unreachable)
  const parent = parents[0];
  const children = parent.data().menuItems ?? [];
  const next = insertBeforeDivider(children, ROW);
  if (next === children) console.log(`  ok      menuItems/${parent.id} — already lists '${ROW}'`);
  else writes.push({ ref: parent.ref, patch: { menuItems: next }, note: `menuItems ${JSON.stringify(children)} → ${JSON.stringify(next)}` });

  // 3. out of the main menu
  const rootChildren = root.data().menuItems ?? [];
  if (!rootChildren.includes(ROW)) console.log(`  ok      menuItems/${ROOT} — does not list '${ROW}'`);
  else writes.push({ ref: root.ref, patch: { menuItems: rootChildren.filter((n) => n !== ROW) }, note: `remove '${ROW}' (${rootChildren.length} → ${rootChildren.length - 1} rows)` });

  for (const w of writes) {
    if (apply) await w.ref.update(w.patch);
    console.log(`  ${apply ? 'update ' : 'would update'} menuItems/${w.ref.id}: ${w.note}`);
  }
  console.log(`\n${apply ? 'writes' : 'would write'}: ${writes.length}`);
  if (!apply && writes.length > 0) console.log('\nRe-run with --apply to write.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
