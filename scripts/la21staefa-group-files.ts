/**
 * ONE-TIME DATA FIX (la21staefa, 2026-12-11) — turns on the «Dateien» segment of every la21staefa
 * group and gives each group its own folder below «Gruppen».
 *
 * WHY: the group view's files segment shows the folder whose okey IS the group key, below the
 * tenant's «Gruppen» folder (`la21staefa-groups`, spec 1.189). Only KISS and Vorstand had one; all
 * other groups had `hasFiles: false`. So documents filed under Gruppen/<group> (e.g. the BTVZ
 * Jahresberichte, moved out of «Website-Dokumente») were not visible in the group.
 *
 * WHAT IT DOES, for every live `kind: 'group'` group of la21staefa (newsletters are skipped):
 * 1. Creates `folders/<groupKey>` (name = group name, parent = la21staefa-groups, ownerKey = the
 *    group's first admin) — the same record `FolderService.ensureGroupFolder` creates.
 * 2. An existing group folder whose ownerKey is not one of the group's admins is refused by the
 *    group view («folder conflict», the files tab stays empty): its ownerKey is set to the first
 *    admin. A folder outside «Gruppen» is moved below it.
 * 3. Sets `hasFiles: true` and `filesFolder: f_<groupKey>` (what GroupStore writes on save).
 *
 * Usage (bundled first: the repo runs .ts scripts as ESM, where extension-less imports fail):
 *   pnpm exec esbuild scripts/la21staefa-group-files.ts --bundle --platform=node --packages=external \
 *     --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/la21staefa-group-files.cjs
 *   node dist/scripts/la21staefa-group-files.cjs            # dry run (default)
 *   node dist/scripts/la21staefa-group-files.cjs --apply    # write
 *
 * Idempotent. Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getFolderIndex, groupsFolderKey, newFolderModel } from '@okr/content-folder-util';

const TENANT = 'la21staefa';
const apply = process.argv.includes('--apply');

async function main(): Promise<void> {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const root = groupsFolderKey(TENANT);
  if (!(await db.collection('folders').doc(root).get()).exists) throw new Error(`folders/${root} missing`);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${TENANT} group files\n`);

  const groups = await db.collection('groups').where('tenants', 'array-contains', TENANT).get();
  for (const g of groups.docs) {
    if (g.get('isArchived') || g.get('kind') !== 'group') continue;
    const name = g.get('name') as string;
    const adminKeys = (g.get('adminKeys') ?? []) as string[];
    const owner = adminKeys[0] ?? '';
    const notes: string[] = [];

    const ref = db.collection('folders').doc(g.id);
    const folder = await ref.get();
    if (!folder.exists) {
      notes.push(`create folder (owner ${owner || '—'})`);
      if (apply) {
        const f = newFolderModel(TENANT, name, [root], owner);
        f.index = getFolderIndex(f);
        const { okey: _okey, ...data } = f;
        await ref.create(JSON.parse(JSON.stringify(data)));
      }
    } else {
      const patch: Record<string, unknown> = {};
      const ownerKey = (folder.get('ownerKey') ?? '') as string;
      if (ownerKey && !adminKeys.includes(ownerKey)) { patch['ownerKey'] = owner; notes.push(`owner ${ownerKey} → ${owner || '—'}`); }
      if (((folder.get('parents') ?? []) as string[])[0] !== root) { patch['parents'] = [root]; notes.push('move below Gruppen'); }
      if (folder.get('isArchived')) { patch['isArchived'] = false; notes.push('unarchive'); }
      if (apply && Object.keys(patch).length) await ref.update(patch);
    }

    const filesFolder = `f_${g.id}`;
    if (g.get('hasFiles') !== true || g.get('filesFolder') !== filesFolder) {
      notes.push('hasFiles on');
      if (apply) await g.ref.update({ hasFiles: true, filesFolder });
    }
    console.log(`  ${g.id.padEnd(30)} ${name.padEnd(26)} ${notes.join(' · ') || 'ok'}`);
  }
  console.log(apply ? '\nDone.' : '\nDry run — nothing written. Re-run with --apply.');
}

main().catch((e) => { console.error(e); process.exit(1); });
