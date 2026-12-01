/**
 * ONE-TIME MIGRATION (spec 1.189) — group folders below a «Gruppen» folder per tenant.
 *
 * 1. Per tenant with groups: the folder `<tenantId>-groups` («Gruppen», top level, no owner, no member uploads).
 * 2. Per group with a folder (folder okey = group okey): `parents[0]` → «Gruppen», name → the group's name.
 * Files are linked to folders by key, so no file moves; a group's sub-folders come along with its folder.
 * Groups without a folder get one on first use — the app creates it below «Gruppen» since this release.
 *
 * RUN AFTER THE RELEASE: the released group view locks its breadcrumb to the group's folder; an older app would
 * show a «Gruppen» crumb there that leads to every group's folders.
 *
 * Usage:
 *   node scripts/migrate-group-folders-1189.mjs                    # dry run (default)
 *   node scripts/migrate-group-folders-1189.mjs --apply             # perform the writes
 *   node scripts/migrate-group-folders-1189.mjs --tenant scs        # one tenant only
 *
 * Re-running after an apply reports only SKIP. Requires: gcloud auth application-default login.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { parseArgs, planAll } from './migrate-group-folders-1189.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply, tenant } = cli;

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const groups = (await db.collection('groups').get()).docs.map((d) => ({ ...d.data(), id: d.id }));
const folders = (await db.collection('folders').get()).docs.map((d) => ({ ...d.data(), id: d.id }));
const plan = planAll({ groups, folders, tenant });

const line = (p) => console.log(`[${p.action.toUpperCase()}] folders/${p.id} — ${p.reason}`);
plan.groupsFolders.forEach(line);
plan.groupFolders.forEach(line);
console.log(`\n  ${plan.withoutFolder.length} group(s) without a folder yet (created below «Gruppen» on first use)\n`);
if (!apply) process.exit(0);

// «Gruppen» first, so no group folder ever points at a parent that does not exist
for (const p of plan.groupsFolders.filter((x) => x.action === 'create')) {
  await db.collection('folders').doc(p.id).create(p.doc);
  console.log(`wrote folders/${p.id}`);
}
for (const p of plan.groupFolders.filter((x) => x.action === 'update')) {
  await db.collection('folders').doc(p.id).update(p.set);
  console.log(`wrote folders/${p.id}`);
}
console.log('\nDone. Re-run without --apply: every line must read SKIP.');
