/**
 * ONE-TIME DATA SEED — the «Datumsanalyse» menu rows (`call`, url `dateAnalysis`, role `memberAdmin`), one per list:
 *   - `membership-date-analysis` in every live `c-membership` context menu (shared doc and forks), above `membership-old-juniors`
 *   - `person-date-analysis` in every live `c-persons`, above `maint-divider`
 *   - `org-date-analysis` at the end of every live `c-orgs`
 *
 * RUN `--apply` ONLY AFTER THE APP RELEASE that ships the `dateAnalysis` handler and the `@item.*-date-analysis`
 * labels — an older client has no `dateAnalysis` case (the row does nothing) and would show the raw key.
 *
 * WHY A SCRIPT AND NOT THE FEATURE PICKER: the rows are declared in the feature catalogue (`relationship` and `subject` block,
 * `libs/tenant/util/src/lib/feature-blocks.ts`), but a picker save creates them only after the functions deploy
 * that ships the new catalogue, and only for the tenant that saves. This script writes the same documents for every
 * tenant that already has the parent menu, with the catalogue's own field values. A copy of
 * `seed-no-team-menu.mjs`; same additive rules (nothing is deleted).
 *
 * Usage:
 *   node scripts/seed-date-analysis-menu.mjs            # dry run (default)
 *   node scripts/seed-date-analysis-menu.mjs --apply    # perform the writes
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { assertMenuLabelsLive, menuLabelsOf } from './lib/menu-labels.mjs';

/** Copied from the catalogue specs in feature-blocks.ts — keep the two in step. `before`: undefined = at the end. */
const ROWS = [
  { parent: 'c-membership', name: 'membership-date-analysis', label: '@item.membership-date-analysis', before: 'membership-old-juniors' },
  { parent: 'c-persons', name: 'person-date-analysis', label: '@item.person-date-analysis', before: 'maint-divider' },
  { parent: 'c-orgs', name: 'org-date-analysis', label: '@item.org-date-analysis', before: undefined },
].map((row) => ({ ...row, action: 'call', url: 'dateAnalysis', roleNeeded: 'memberAdmin', icon: 'calendar' }));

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
    menuItems: [],
    // isArchived is REQUIRED: getSystemQuery filters `isArchived == false`, which skips docs missing the field.
    isArchived: false,
    index: `n:${spec.name} a:${spec.action} k:${spec.name}`,
  };
}

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  const menuItems = db.collection('menuItems');

  let writes = 0;

  // 1. the live parent menus and their tenants; no write before the labels of every row are known to be live
  const plans = [];
  for (const row of ROWS) {
    const parents = (await menuItems.where('name', '==', row.parent).get()).docs.filter(d => d.data().isArchived !== true);
    const tenants = [...new Set(parents.flatMap(d => d.data().tenants ?? []))].sort();
    console.log(`${apply ? 'APPLY' : 'DRY RUN'} — tenants with '${row.parent}': ${tenants.join(', ') || 'none, skipped'}`);
    if (parents.length > 0) plans.push({ row, parents, tenants });
  }
  console.log('');
  for (const { row, tenants } of plans) await assertMenuLabelsLive(menuLabelsOf([row]), tenants, { apply });

  for (const { row, parents, tenants } of plans) {
    // 2. the catalogue document: create, or extend (tenants, unarchive) only
    const existing = (await menuItems.where('name', '==', row.name).get()).docs;
    if (existing.length === 0) {
      // create(), not set(): a concurrent creation must fail loudly rather than overwrite.
      if (apply) await menuItems.doc(row.name).create(newDoc(row, tenants));
      console.log(`  ${apply ? 'create ' : 'would create'} menuItems/${row.name} (${row.action}, ${row.roleNeeded}) tenants=[${tenants.join(', ')}]`);
      writes++;
    }
    const covered = new Set(existing.flatMap(d => d.data().tenants ?? []));
    for (const [i, snap] of existing.entries()) {
      const data = snap.data();
      const patch = {};
      // a tenant with its own fork is covered; the first doc takes the tenants no doc covers yet
      const missingTenants = i === 0 ? tenants.filter(t => !covered.has(t)) : [];
      if (missingTenants.length > 0) patch.tenants = [...(data.tenants ?? []), ...missingTenants];
      if (data.isArchived === true) patch.isArchived = false;
      if (data.url !== row.url || data.action !== row.action || data.roleNeeded !== row.roleNeeded) {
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

    // 3. hang the row into every parent document (shared + forks)
    for (const snap of parents) {
      const children = snap.data().menuItems ?? [];
      if (children.includes(row.name)) {
        console.log(`  ok      menuItems/${snap.id} — already lists '${row.name}'`);
        continue;
      }
      const at = row.before ? children.indexOf(row.before) : -1;
      const next = at >= 0 ? [...children.slice(0, at), row.name, ...children.slice(at)] : [...children, row.name];
      if (apply) await snap.ref.update({ menuItems: next });
      console.log(`  ${apply ? 'update ' : 'would update'} menuItems/${snap.id}: insert '${row.name}' ${at >= 0 ? `before '${row.before}'` : 'at the end'}`);
      writes++;
    }
  }

  console.log(`\n${apply ? 'writes' : 'would write'}: ${writes}`);
  if (!apply) console.log('\nRe-run with --apply to write.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
