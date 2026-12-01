/**
 * ONE-TIME SEED (spec 1.189, file browser) — after the release that carries the labels and code.
 *
 * 1. Menu rows, for the union of the tenants of every live `docs-menu` doc (forks included):
 *    - `files-view-edit` («Ansicht bearbeiten») and `c-files`, the context menu of a saved view's page;
 *    - `document-root` («Alle Dateien»), inserted first in each «Dokumente» submenu (before `document-all`).
 *    Created, or their tenants extended; no other field of an existing row is touched.
 *    Why a script: `docs-menu` is one shared doc. A picker save would append the child for all tenants but give
 *    the row only to the saving tenant: the admins of the others would see «Missing: document-root».
 * 2. The `section_type` category gets the item `files`, so the section picker offers the file view.
 * 3. Phase 4 (`folder-add`): the shared `folder-add` row joins `c-documents` and `c-files` after `files-add`.
 * 4. Phase 4 (`retire-old-rows`): `document-all` and `folder-all` leave every «Dokumente» submenu that lists
 *    «Alle Dateien». The documents stay; other parents (elab's own `main_elab`) are reported, not changed.
 * 5. `root-role`: `app-config/elab.documentRootRole` = registered (absent elsewhere = contentAdmin).
 * 6. `elab-root-row`: elab's own member row `document-all_elab` opens the root instead of the flat list.
 *
 * An archived row, a fork and a duplicate are reported and nothing is written for them. The shared children of
 * `c-files` must already cover every tenant; a gap is reported (WARN), not fixed. Re-running after an apply
 * reports only SKIP (and the WARN lines that need a decision by hand).
 *
 * RELEASE FIRST: --apply is refused while a label is missing in the live menu bundle of a target tenant
 * (override: --allow-unreleased-labels).
 *
 * Usage:
 *   node scripts/seed-file-browser-1189.mjs            # dry run (default)
 *   node scripts/seed-file-browser-1189.mjs --apply    # perform the writes
 *   node scripts/seed-file-browser-1189.mjs --only files-view-edit,c-files   # only these parts (also: document-root,
 *                                                                         # section_type); everything else is skipped
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { assertMenuLabelsLive } from './lib/menu-labels.mjs';
import {
  CATEGORY_PART, FOLDER_ADD_INSERTS, FOLDER_ADD_PART, PARENT_NAME, REPOINT_PART, REPOINTS, RETIRE_PART, ROOT_ROLE_PART, ROOT_ROLES, ROWS,
  SECTION_TYPE_CATEGORY, collectTenants, otherRetiredParents, parseArgs, planCategory, planInsertAfter, planParent, planRepoint, planRetire,
  planRootRole, planRow, rowTenants, uncoveredChildren,
} from './seed-file-browser-1189.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply, only } = cli;
const rows = ROWS.filter((r) => only.includes(r.name));

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const col = db.collection('menuItems');
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const line = (p) => console.log(`[${p.action.toUpperCase()}] ${p.col ?? 'menuItems'}/${p.id} — ${p.reason}`);
const byName = async (c, name) => (await db.collection(c).where('name', '==', name).get()).docs.map((s) => ({ ...s.data(), id: s.id }));

// ---- plan
const parents = await byName('menuItems', PARENT_NAME);
const tenants = collectTenants(parents);
const rowPlans = [];
for (const row of rows) {
  const plan = planRow(row, await byName('menuItems', row.name), tenants);
  rowPlans.push({ row, plan });
  line(plan);
  if (plan.action === 'create') console.log(JSON.stringify(plan.doc, null, 2).replace(/^/gm, '    '));
  const shared = (row.children ?? []).filter((c) => !ROWS.some((r) => r.name === c));
  if (shared.length) {
    const childDocs = Object.fromEntries(await Promise.all(shared.map(async (c) => [c, await byName('menuItems', c)])));
    for (const [child, missing] of Object.entries(uncoveredChildren(childDocs, tenants))) {
      console.log(`[WARN] menuItems/${child} — child of ${row.name} not visible to [${missing.join(', ')}]`);
    }
  }
}
const root = rowPlans.find((r) => r.row.parent);
const parentPlans = root ? parents.map((d) => planParent(d, root.row.name, root.plan.tenants)) : [];
parentPlans.forEach(line);
// phase 4: folder-add into the file browser's context menus
const folderAddPlans = [];
if (only.includes(FOLDER_ADD_PART)) {
  const covered = rowTenants(await byName('menuItems', 'folder-add'));
  for (const { parent, child, after } of FOLDER_ADD_INSERTS) {
    for (const d of await byName('menuItems', parent)) folderAddPlans.push({ ...planInsertAfter(d, child, after, covered), after, child });
  }
  folderAddPlans.forEach(line);
}
// phase 4: retire document-all / folder-all from «Dokumente» (only where «Alle Dateien» is, or is inserted now)
// planned on each submenu as it will be after the «Alle Dateien» insert, so the dry run shows the end state
const afterInsert = new Map(parentPlans.filter((p) => p.action === 'update').map((p) => [p.id, p.menuItems]));
const retirePlans = only.includes(RETIRE_PART)
  ? parents.map((d) => planRetire(afterInsert.has(d.id) ? { ...d, menuItems: afterInsert.get(d.id) } : d))
  : [];
retirePlans.forEach(line);
if (only.includes(RETIRE_PART)) {
  const all = (await col.get()).docs.map((x) => ({ ...x.data(), id: x.id }));
  for (const o of otherRetiredParents(all)) {
    console.log(`[INFO] menuItems/${o.id} [${o.tenants.join(', ')}] still lists ${o.row} — not a «Dokumente» submenu, left as it is`);
  }
}
// owner decision 2026-12-01: elab's members use the file browser's root
const rootRolePlans = only.includes(ROOT_ROLE_PART)
  ? await Promise.all(Object.entries(ROOT_ROLES).map(async ([t, role]) => ({
    ...planRootRole(t, (await db.collection('app-config').doc(t).get()).data(), role), col: 'app-config' })))
  : [];
rootRolePlans.forEach(line);
const repointPlans = only.includes(REPOINT_PART)
  ? await Promise.all(REPOINTS.map(async (r) => planRepoint((await col.doc(r.id).get()).data(), r)))
  : [];
repointPlans.forEach(line);
const categoryPlans = only.includes(CATEGORY_PART)
  ? (await byName('categories', SECTION_TYPE_CATEGORY)).map((d) => ({ ...planCategory(d), col: 'categories' }))
  : [];
categoryPlans.forEach(line);
if (only.length < ROWS.length + 5) console.log(`  only    ${only.join(', ')} — the other parts are skipped\n`);

const labels = rows.map((r) => r.spec.label).filter((l) => l.startsWith('@item.'));
if (labels.length) await assertMenuLabelsLive(labels, tenants, { apply });
if (!apply) process.exit(0);

// ---- write: rows first (children before the context menu that lists them), then the submenus, then the category
for (const { plan } of rowPlans) {
  if (plan.action === 'create') {
    await col.doc(plan.id).create(plan.doc);
    console.log(`wrote menuItems/${plan.id}`);
  } else if (plan.action === 'extend') {
    await col.doc(plan.id).update({ tenants: FieldValue.arrayUnion(...plan.missing) });
    console.log(`wrote menuItems/${plan.id}`);
  }
}

// Re-read inside a transaction, re-plan against the row as it is now, write only if still needed.
for (const p of parentPlans.filter((x) => x.action === 'update')) {
  const ref = col.doc(p.id);
  const re = await db.runTransaction(async (tx) => {
    const [snap, rowSnap] = [await tx.get(ref), await tx.get(col.doc(root.row.name))];
    if (!snap.exists) return { id: p.id, action: 'warn', reason: 'gone' };
    const covered = rowSnap.exists && rowSnap.data().isArchived !== true ? rowSnap.data().tenants ?? [] : [];
    const plan = planParent({ ...snap.data(), id: snap.id }, root.row.name, covered);
    if (plan.action === 'update') tx.update(ref, { menuItems: plan.menuItems });
    return plan;
  });
  if (re.action === 'update') console.log(`wrote menuItems/${p.id}`);
  else line(re);
}

for (const p of folderAddPlans.filter((x) => x.action === 'update')) {
  const ref = col.doc(p.id);
  const re = await db.runTransaction(async (tx) => {
    const [snap, childDocs] = [await tx.get(ref), await byName('menuItems', p.child)];
    if (!snap.exists) return { id: p.id, action: 'warn', reason: 'gone' };
    const plan = planInsertAfter({ ...snap.data(), id: snap.id }, p.child, p.after, rowTenants(childDocs));
    if (plan.action === 'update') tx.update(ref, { menuItems: plan.menuItems });
    return plan;
  });
  if (re.action === 'update') console.log(`wrote menuItems/${p.id}`);
  else line(re);
}

// after the «Alle Dateien» insert above: planRetire re-checks that the submenu lists it now
for (const p of retirePlans.filter((x) => x.action === 'update')) {
  const ref = col.doc(p.id);
  const re = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { id: p.id, action: 'warn', reason: 'gone' };
    const plan = planRetire({ ...snap.data(), id: snap.id });
    if (plan.action === 'update') tx.update(ref, { menuItems: plan.menuItems });
    return plan;
  });
  if (re.action === 'update') console.log(`wrote menuItems/${p.id}`);
  else line(re);
}

// the role before the row, so elab's members never land on a root that still turns them away
for (const p of [...rootRolePlans, ...repointPlans].filter((x) => x.action === 'update')) {
  await db.collection(p.col ?? 'menuItems').doc(p.id).update(p.set);
  console.log(`wrote ${p.col ?? 'menuItems'}/${p.id}`);
}

for (const p of categoryPlans.filter((x) => x.action === 'update')) {
  const ref = db.collection('categories').doc(p.id);
  const re = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { id: p.id, action: 'warn', reason: 'gone', col: 'categories' };
    const plan = { ...planCategory({ ...snap.data(), id: snap.id }), col: 'categories' };
    if (plan.action === 'update') tx.update(ref, { items: plan.items });
    return plan;
  });
  if (re.action === 'update') console.log(`wrote categories/${p.id}`);
  else line(re);
}
console.log('\nDone. Re-run without --apply: every line must read SKIP (WARN lines stay for a decision by hand).');
