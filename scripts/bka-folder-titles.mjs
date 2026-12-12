/**
 * ONE-TIME DATA FIX (spec bka-website-cms 1.221 §8) — gives the bka album folders their display title and
 * website order. The folders were created with lower-case names only («fruehling»); brunokaiser.ch draws
 * the folder `title` («Frühling») and orders the themes and galleries by `sortOrder`.
 *
 * Sets `title` and `sortOrder` (nothing else) on the live folders of tenant bka whose `name` is in the map
 * of scripts/bka-folder-titles.logic.mjs. Folders not in the map, archived folders and names used twice
 * are listed and left alone. Idempotent: a re-run after --apply reports every folder as unchanged.
 * Note: the titles also show in bka-app's album.
 *
 * Usage:
 *   node scripts/bka-folder-titles.mjs            # dry run (default): prints old → new per folder
 *   node scripts/bka-folder-titles.mjs --apply    # performs the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS). PRODUCTION DATA.
 */
import { describeUpdate, FOLDER_TITLES, planFolderTitleUpdates } from './bka-folder-titles.logic.mjs';
import { getDb } from './lib/website-tooling.mjs';

const TENANT = 'bka';

const args = process.argv.slice(2);
if (args.some((a) => a !== '--apply' && a !== '--dry-run')) {
  console.error('Usage: node scripts/bka-folder-titles.mjs [--dry-run|--apply]');
  process.exit(1);
}
const apply = args.includes('--apply') && !args.includes('--dry-run');
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const db = await getDb();
const snap = await db.collection('folders').where('tenants', 'array-contains', TENANT).get();
const folders = snap.docs.map((d) => ({ okey: d.id, ...d.data() }));
const plan = planFolderTitleUpdates(folders, FOLDER_TITLES);

console.log(`${folders.length} folders of tenant ${TENANT}.\n`);
console.log(`Update (${plan.updates.length}):`);
for (const u of plan.updates) console.log(`  ${describeUpdate(u)}`);
if (plan.unchanged.length) console.log(`\nUnchanged (${plan.unchanged.length}): ${plan.unchanged.map((f) => f.name).join(', ')}`);
if (plan.unknown.length) console.log(`\nNot in the map, left alone (${plan.unknown.length}): ${plan.unknown.map((f) => `${f.name} (${f.okey})`).join(', ')}`);
if (plan.archived.length) console.log(`\nArchived, left alone (${plan.archived.length}): ${plan.archived.map((f) => f.name).join(', ')}`);
if (plan.ambiguous.length) console.log(`\nName used more than once, left alone (${plan.ambiguous.length}): ${plan.ambiguous.map((f) => `${f.name} (${f.okey})`).join(', ')}`);
if (plan.missing.length) console.log(`\nIn the map, no such folder (${plan.missing.length}): ${plan.missing.join(', ')}`);

if (!apply) {
  console.log('\nNothing written.');
  process.exit(0);
}
for (const u of plan.updates) {
  await db.collection('folders').doc(u.okey).update({ title: u.to.title, sortOrder: u.to.sortOrder });
  console.log(`wrote folders/${u.okey} (${u.name})`);
}
console.log(`\nDone: ${plan.updates.length} folders updated. Re-run without --apply: «Update (0)».`);
process.exit(0);
