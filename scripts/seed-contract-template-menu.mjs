/**
 * ONE-TIME SEED (spec 1.246) — the menu row `contract-add-from-template` («Vertrag aus Vorlage») in the context menu of the
 * contract list, for every tenant that has the block `contracts`.
 *
 * Why a script: `c-contracts` is one shared doc. The first tenant that saves the picker would append the child there for all
 * tenants, while the row itself gets only the saving tenant: the others see «Missing: contract-add-from-template».
 *
 * 1. Row: `menuItems/contract-add-from-template` is created, or its tenants extended, to the tenants that have the block and
 *    share or own a live doc named `c-contracts`. No other field of an existing row is touched.
 * 2. Menus (every doc named `c-contracts`, forks included): the row is inserted at the start, unless it is listed already.
 *    The other entries keep their order. A menu with a tenant the row does not cover is left alone.
 * An archived row, a fork of it and a duplicate are reported and nothing is written for them.
 * Re-running after an apply reports only SKIP (and the WARN lines that need a decision by hand).
 *
 * RELEASE FIRST: --apply is refused while the label is missing in the live menu bundle of a target tenant
 * (override: --allow-unreleased-labels).
 *
 * Usage:
 *   node scripts/seed-contract-template-menu.mjs            # dry run (default)
 *   node scripts/seed-contract-template-menu.mjs --apply    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';

import { assertMenuLabelsLive } from './lib/menu-labels.mjs';
import { BLOCK_ID, PARENT_NAME, ROW_NAME, ROW_SPEC, collectTenants, parseArgs, planParent, planRow } from './seed-contract-template-menu.logic.mjs';

const { apply, error } = parseArgs(process.argv.slice(2));
if (error) {
  console.error(error);
  process.exit(1);
}

const jiti = createJiti(import.meta.url, { interopDefault: true });
const lib = (file) => jiti.import(fileURLToPath(new URL(`../libs/tenant/util/src/lib/${file}`, import.meta.url)));
const { FEATURE_BLOCKS } = await lib('feature-blocks.ts');
const { effectiveFeatures } = await lib('feature-rollout.util.ts');

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const col = db.collection('menuItems');
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const line = (p) => console.log(`[${p.action.toUpperCase()}] menuItems/${p.id} — ${p.reason}`);
const byName = async (name) => (await col.where('name', '==', name).get()).docs.map((s) => ({ ...s.data(), id: s.id }));

const [configs, rolloutDocs] = await Promise.all([db.collection('app-config').get(), db.collection('feature-rollout').get()]);
const rollouts = rolloutDocs.docs.map((d) => ({ okey: d.id, ...d.data() }));
const withBlock = configs.docs
  .filter((d) => effectiveFeatures({ catalogue: FEATURE_BLOCKS, rollouts, enabled: d.data().enabledFeatures, tenantId: d.id }).has(BLOCK_ID))
  .map((d) => d.id);
console.log(`Tenants with the block «${BLOCK_ID}»: ${withBlock.join(', ') || 'none'}`);

const parents = await byName(PARENT_NAME);
const tenants = collectTenants(parents, withBlock);
const row = planRow(await byName(ROW_NAME), tenants);
line(row);
if (row.action === 'create') console.log(JSON.stringify(row.doc, null, 2).replace(/^/gm, '    '));
const parentPlans = parents.map((d) => planParent(d, row.tenants, withBlock));
parentPlans.forEach(line);

await assertMenuLabelsLive([ROW_SPEC.label], tenants, { apply });
if (!apply) process.exit(0);

// The row first: a menu must never list a row its tenants cannot read.
if (row.action === 'create') {
  await col.doc(row.id).create(row.doc);
  console.log(`wrote menuItems/${row.id}`);
} else if (row.action === 'extend') {
  await col.doc(row.id).update({ tenants: FieldValue.arrayUnion(...row.missing) });
  console.log(`wrote menuItems/${row.id}`);
}

// Re-read inside a transaction, re-plan against the row as it is now, write only if still needed.
for (const p of parentPlans.filter((x) => x.action === 'update')) {
  const ref = col.doc(p.id);
  const re = await db.runTransaction(async (tx) => {
    const [snap, rowSnap] = [await tx.get(ref), await tx.get(col.doc(ROW_NAME))];
    if (!snap.exists) return { id: p.id, action: 'warn', reason: 'gone' };
    const covered = rowSnap.exists && rowSnap.data().isArchived !== true ? rowSnap.data().tenants ?? [] : [];
    const plan = planParent({ ...snap.data(), id: snap.id }, covered, withBlock);
    if (plan.action === 'update') tx.update(ref, { menuItems: plan.menuItems });
    return plan;
  });
  if (re.action === 'update') console.log(`wrote menuItems/${p.id}`);
  else line(re);
}
console.log('\nDone. Re-run without --apply: every line must read SKIP (WARN lines stay for a decision by hand).');
