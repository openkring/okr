/**
 * ONE-TIME DATA SEED — «Externen Kalender abonnieren» (spec 1.240):
 *   - `calevent-subscribe-external`, a `call` row (url `subscribeExternal`, role `privileged`) in every live
 *     `c-calevents` context menu (shared doc and forks), right after `calevent-sync`;
 *   - item `external` in each tenant's `calevent_type` category, if missing — the type imported events carry
 *     (`external-feed.sync.ts`). The new item copies the keys of an existing item of the same list.
 *
 * RUN `--apply` ONLY AFTER THE APP RELEASE that ships the `subscribeExternal` handler and the
 * `@item.calevent-subscribe-external` label — `assertMenuLabelsLive` refuses `--apply` until then — and after the
 * functions deploy that ships the `subscribeExternalCalendar` callable.
 *
 * WHY A SCRIPT AND NOT THE FEATURE PICKER: the row is declared in the feature catalogue (`calevent` block,
 * `libs/tenant/util/src/lib/feature-blocks.ts`), but a picker save creates it only after the functions deploy that
 * ships the new catalogue, and only for the tenant that saves. A copy of `seed-no-team-menu.mjs`; same additive rules
 * (nothing is deleted).
 *
 * Category lists with `translateItems: false` (e.g. la21staefa's, whose item NAMES are the labels) are skipped without
 * `--with-untranslated`. Pass it only once those tenants run a release after v7.74.0: from then on `getItemLabel`
 * translates the item `external` there too, before it the raw word shows. The item keeps the name `external`,
 * because the sync stores exactly that type.
 *
 * Usage:
 *   node scripts/seed-external-calendar-1240.mjs            # dry run (default)
 *   node scripts/seed-external-calendar-1240.mjs --apply    # perform the writes
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { assertMenuLabelsLive, menuLabelsOf } from './lib/menu-labels.mjs';

const PARENT = 'c-calevents';
const ROW = 'calevent-subscribe-external';
const AFTER = 'calevent-sync';

const CATEGORY = 'calevent_type';
const TYPE_ITEM = 'external';
const TYPE_ICON = 'sync';

/** Copied from the catalogue specs in feature-blocks.ts — keep the two in step. */
const SPECS = [
  { name: ROW, action: 'call', url: 'subscribeExternal', roleNeeded: 'privileged', icon: 'sync', label: '@item.calevent-subscribe-external', menuItems: [] },
];

/** The sorted tenants of a list of document snapshots. */
const tenantsOf = (snaps) => [...new Set(snaps.flatMap(d => d.data().tenants ?? []))].sort();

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

/** A new category item with the same keys as `template`: name and icon set, every other string field empty. */
function newItem(template) {
  const item = {};
  for (const [key, value] of Object.entries(template ?? {})) item[key] = typeof value === 'string' ? '' : value;
  item.name = TYPE_ITEM;
  item.icon = TYPE_ICON;
  return item;
}

const apply = process.argv.includes('--apply');
const withUntranslated = process.argv.includes('--with-untranslated');

async function seedMenu(db, parents) {
  const menuItems = db.collection('menuItems');
  let writes = 0;

  // 1. the tenants that have the calendar's context menu (the label guard ran in main())
  if (parents.length === 0) {
    console.log(`No active menuItems doc named '${PARENT}' — no menu writes.`);
    return 0;
  }
  const tenants = tenantsOf(parents);
  console.log(`menu — tenants with '${PARENT}': ${tenants.join(', ')}\n`);

  // 2. the catalogue document: create, or extend (tenants, children, unarchive) only
  for (const spec of SPECS) {
    const existing = (await menuItems.where('name', '==', spec.name).get()).docs;
    if (existing.length === 0) {
      const ref = menuItems.doc(spec.name);
      // create(), not set(): a concurrent creation must fail loudly rather than overwrite.
      if (apply) await ref.create(newDoc(spec, tenants));
      console.log(`  ${apply ? 'create ' : 'would create'} menuItems/${spec.name} (${spec.action}, ${spec.roleNeeded}) tenants=[${tenants.join(', ')}]`);
      writes++;
      continue;
    }
    for (const snap of existing) {
      const data = snap.data();
      const patch = {};
      const missingTenants = tenants.filter(t => !(data.tenants ?? []).includes(t));
      if (missingTenants.length > 0) patch.tenants = [...(data.tenants ?? []), ...missingTenants];
      if (data.isArchived === true) patch.isArchived = false;
      if (data.url !== spec.url || data.action !== spec.action || data.roleNeeded !== spec.roleNeeded) {
        console.log(`  note    menuItems/${snap.id} differs from the catalogue (url/action/roleNeeded) — left as is`);
      }
      if (Object.keys(patch).length === 0) {
        console.log(`  ok      menuItems/${snap.id} — already complete`);
        continue;
      }
      if (apply) await snap.ref.update(patch);
      console.log(`  ${apply ? 'update ' : 'would update'} menuItems/${snap.id}: ${JSON.stringify(patch)}`);
      writes++;
    }
  }

  // 3. hang the row into every c-calevents document (shared + forks)
  for (const snap of parents) {
    const children = snap.data().menuItems ?? [];
    if (children.includes(ROW)) {
      console.log(`  ok      menuItems/${snap.id} — already lists '${ROW}'`);
      continue;
    }
    const at = children.indexOf(AFTER);
    const next = at >= 0 ? [...children.slice(0, at + 1), ROW, ...children.slice(at + 1)] : [...children, ROW];
    if (apply) await snap.ref.update({ menuItems: next });
    console.log(`  ${apply ? 'update ' : 'would update'} menuItems/${snap.id} [${(snap.data().tenants ?? []).join(', ')}]: insert '${ROW}' ${at >= 0 ? `after '${AFTER}'` : 'at the end'}`);
    writes++;
  }
  return writes;
}

async function seedCategory(lists) {
  let writes = 0;
  console.log(`\ncategory — ${lists.length} active '${CATEGORY}' list(s)\n`);
  for (const snap of lists) {
    const data = snap.data();
    const items = data.items ?? [];
    const where = `categories/${snap.id} [${(data.tenants ?? []).join(', ')}]`;
    if (items.some(i => i?.name === TYPE_ITEM)) {
      console.log(`  ok      ${where} — already has '${TYPE_ITEM}'`);
      continue;
    }
    if (data.translateItems !== true && !(withUntranslated && data.i18n)) {
      console.log(`  skip    ${where} — translateItems is off; pass --with-untranslated once the tenant runs a release after v7.74.0`);
      continue;
    }
    const item = newItem(items[0]);
    // the whole array, not arrayUnion: the item order is the display order, and an item is a map
    if (apply) await snap.ref.update({ items: [...items, item] });
    console.log(`  ${apply ? 'update ' : 'would update'} ${where}: append item ${JSON.stringify(item)}`);
    writes++;
  }
  return writes;
}

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — seed-external-calendar-1240\n`);

  // The release guard runs before BOTH steps, also when no tenant has a calendar context menu yet: the category
  // item `external` ships its label with the same app release as the menu row.
  const parents = (await db.collection('menuItems').where('name', '==', PARENT).get()).docs.filter(d => d.data().isArchived !== true);
  const lists = (await db.collection('categories').where('name', '==', CATEGORY).get()).docs.filter(d => d.data().isArchived !== true);
  await assertMenuLabelsLive(menuLabelsOf(SPECS), tenantsOf([...parents, ...lists]), { apply });

  const writes = (await seedMenu(db, parents)) + (await seedCategory(lists));

  console.log(`\n${apply ? 'writes' : 'would write'}: ${writes}`);
  if (!apply) console.log('\nRe-run with --apply to write.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
