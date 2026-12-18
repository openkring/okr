/**
 * SUPERSEDED 2026-12-18: the row is now a catalogue row of the `contracts` block under `aoc-menu`, and
 * scripts/move-subscription-cost-menu.mjs moves the live bkg row there. Do not re-run this script with the
 * default `--parent=main_bkg`: it would hang the row into the main menu again.
 *
 * ONE-TIME DATA SEED — the bkg menu row for the platform cost dashboard (spec 1.198):
 *   - `subscription-cost`, a `navigate` row (url `/subscription-cost`, role `admin`, icon `chart`,
 *     label `@business/subscription-cost/util.title`), tenants `['bkg']`,
 *     hung into bkg's main menu `main_bkg` (default; override with `--parent=<name>`).
 *
 * WHY A SCRIPT: the page is a bkg-only admin page, not a catalogue feature block, so no picker
 * save creates its row. The label is a lib-scoped i18n key (not `@item.*`), so the menu-label
 * release guard does not apply; release the app carrying the page and its i18n first anyway.
 *
 * WHAT IT WRITES — additive only (same rules as the sibling seed scripts):
 *  - a missing `menuItems/subscription-cost` is CREATED (doc id === name; `create()`, never `set()`);
 *  - an existing one is only EXTENDED (missing tenant, `isArchived: true` reset); url/action/
 *    roleNeeded/label are never overwritten (a difference is only reported);
 *  - the row is appended to the parent's `menuItems[]` when not already listed. Nothing else changes.
 *  It never touches `app-config` or `enabledFeatures`. Lookup is by `name`, never by doc id.
 *
 * Usage:
 *   node scripts/seed-subscription-cost-menu.mjs                       # dry run (default)
 *   node scripts/seed-subscription-cost-menu.mjs --dry-run             # dry run (explicit)
 *   node scripts/seed-subscription-cost-menu.mjs --apply               # perform the writes
 *   node scripts/seed-subscription-cost-menu.mjs --parent=main_bkg     # parent menu (default main_bkg)
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const apply = process.argv.includes('--apply');
const PARENT = (process.argv.find((a) => a.startsWith('--parent=')) ?? '--parent=main_bkg').slice('--parent='.length);
const TENANT = 'bkg';

const SPEC = {
  name: 'subscription-cost',
  action: 'navigate',
  url: '/subscription-cost',
  roleNeeded: 'admin',
  icon: 'chart',
  label: '@business/subscription-cost/util.title',
  menuItems: [],
};

/** The shape `planMenuOps` creates (`libs/tenant/util/src/lib/menu-seed.util.ts`). */
function newDoc(spec, tenants) {
  return {
    name: spec.name,
    url: spec.url,
    action: spec.action,
    roleNeeded: spec.roleNeeded,
    icon: spec.icon,
    label: spec.label,
    tenants,
    menuItems: spec.menuItems,
    // isArchived is REQUIRED: getSystemQuery filters `isArchived == false`, which skips docs missing the field.
    isArchived: false,
    index: `n:${spec.name} a:${spec.action} k:${spec.name}`,
  };
}

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  const menuItems = db.collection('menuItems');
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — row '${SPEC.name}' into '${PARENT}' for tenant '${TENANT}'\n`);
  let writes = 0;

  // 1. the row itself: create, or extend only
  const existing = (await menuItems.where('name', '==', SPEC.name).get()).docs;
  if (existing.length === 0) {
    const doc = newDoc(SPEC, [TENANT]);
    if (apply) await menuItems.doc(SPEC.name).create(doc);
    console.log(`  ${apply ? 'create ' : 'would create'} menuItems/${SPEC.name}: ${JSON.stringify(doc)}`);
    writes++;
  }
  for (const snap of existing) {
    const data = snap.data();
    const patch = {};
    if (!(data.tenants ?? []).includes(TENANT)) patch.tenants = [...(data.tenants ?? []), TENANT];
    if (data.isArchived === true) patch.isArchived = false;
    if (data.url !== SPEC.url || data.action !== SPEC.action || data.roleNeeded !== SPEC.roleNeeded) {
      console.log(`  note    menuItems/${snap.id} differs from the spec (url/action/roleNeeded) — left as is`);
    }
    if (Object.keys(patch).length === 0) {
      console.log(`  ok      menuItems/${snap.id} — already complete`);
      continue;
    }
    if (apply) await snap.ref.update(patch);
    console.log(`  ${apply ? 'update ' : 'would update'} menuItems/${snap.id}: ${JSON.stringify(patch)}`);
    writes++;
  }

  // 2. hang it into the parent menu (lookup by name; the root's id equals its name)
  const parents = (await menuItems.where('name', '==', PARENT).get()).docs.filter(
    (d) => d.data().isArchived !== true && (d.data().tenants ?? []).includes(TENANT),
  );
  if (parents.length === 0) {
    console.log(`  WARN    no active menuItems doc named '${PARENT}' for tenant '${TENANT}' — row not hung in (pass --parent=<name>)`);
  }
  for (const snap of parents) {
    const children = snap.data().menuItems ?? [];
    if (children.includes(SPEC.name)) {
      console.log(`  ok      menuItems/${snap.id} — already lists '${SPEC.name}'`);
      continue;
    }
    if (apply) await snap.ref.update({ menuItems: [...children, SPEC.name] });
    console.log(`  ${apply ? 'update ' : 'would update'} menuItems/${snap.id}: append '${SPEC.name}' (was ${children.length} rows)`);
    writes++;
  }

  console.log(`\n${apply ? 'writes' : 'would write'}: ${writes}`);
  if (!apply) console.log('\nRe-run with --apply to write.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
