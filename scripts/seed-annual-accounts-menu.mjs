/**
 * ONE-TIME DATA SEED — the «Jahresrechnungen» menu row: `annual-accounts`, a `navigate` row (url `/annual-accounts`,
 * role `registered`) at the end of the «Finanzen» submenu (`finance-menu` and its forks), and the context menu of the
 * page: `c-annual-accounts` with the rows `annual-accounts-export` and `annual-accounts-pdf`. Safe to run again.
 *
 * Only for tenants with default books (`app-config/{tenantId}.defaultAccountingTenantId`): the page shows the closed
 * years of exactly those books and would be empty for the others. A submenu shared with a tenant without
 * default books is left alone (it would show «Missing: annual-accounts» there).
 *
 * RUN `--apply` ONLY AFTER the functions deploy (`ledger`, op getAnnualAccounts) AND the app release that ships the
 * route — the row is visible to every member.
 *
 * Usage:
 *   node scripts/seed-annual-accounts-menu.mjs            # dry run (default)
 *   node scripts/seed-annual-accounts-menu.mjs --apply    # perform the writes
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { assertMenuLabelsLive, menuLabelsOf } from './lib/menu-labels.mjs';

const PARENT = 'finance-menu';
const ROW = 'annual-accounts';

/** Copied from the catalogue specs in feature-blocks.ts — keep the two in step. */
const SPECS = [
  { name: ROW, action: 'navigate', url: '/annual-accounts', roleNeeded: 'registered', icon: 'chart', label: '@item.annual-accounts', menuItems: [] },
  { name: 'annual-accounts-export', action: 'call', url: 'exportCsv', roleNeeded: 'registered', icon: 'download', label: '@item.annual-accounts-export', menuItems: [] },
  { name: 'annual-accounts-pdf', action: 'call', url: 'exportPdf', roleNeeded: 'registered', icon: 'document', label: '@item.annual-accounts-pdf', menuItems: [] },
  { name: 'c-annual-accounts', action: 'context', url: '', roleNeeded: 'registered', icon: 'help-circle', label: '', menuItems: ['annual-accounts-export', 'annual-accounts-pdf'] },
];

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

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const menuItems = db.collection('menuItems');

  // 1. the finance submenus whose tenants all have default books
  const withBooks = new Set((await db.collection('app-config').get()).docs.filter(d => d.data().defaultAccountingTenantId).map(d => d.id));
  const parents = (await menuItems.where('name', '==', PARENT).get()).docs.filter(d => {
    if (d.data().isArchived === true) return false;
    const without = (d.data().tenants ?? []).filter(t => !withBooks.has(t));
    if (without.length > 0) console.log(`  skip    menuItems/${d.id} — no default books: ${without.join(', ')}`);
    return without.length === 0;
  });
  if (parents.length === 0) {
    console.log(`No '${PARENT}' of a tenant with default books — nothing to do.`);
    return;
  }
  const tenants = [...new Set(parents.flatMap(d => d.data().tenants ?? []))].sort();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — tenants with '${PARENT}': ${tenants.join(', ')}\n`);
  await assertMenuLabelsLive(menuLabelsOf(SPECS), tenants, { apply });

  let writes = 0;

  // 2. the catalogue documents: create, or extend (tenants, children, unarchive) only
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
      const missingChildren = spec.menuItems.filter(k => !(data.menuItems ?? []).includes(k));
      if (missingChildren.length > 0) patch.menuItems = [...(data.menuItems ?? []), ...missingChildren];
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

  // 3. hang the row into every finance-menu document (shared + forks)
  for (const snap of parents) {
    const children = snap.data().menuItems ?? [];
    if (children.includes(ROW)) {
      console.log(`  ok      menuItems/${snap.id} — already lists '${ROW}'`);
      continue;
    }
    if (apply) await snap.ref.update({ menuItems: [...children, ROW] });
    console.log(`  ${apply ? 'update ' : 'would update'} menuItems/${snap.id}: append '${ROW}'`);
    writes++;
  }

  console.log(`\n${apply ? 'writes' : 'would write'}: ${writes}`);
  if (!apply) console.log('\nRe-run with --apply to write.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
