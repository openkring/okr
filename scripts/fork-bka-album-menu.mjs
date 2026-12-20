/**
 * ONE-TIME DATA FIX — gives bka its own «Album» menu row, pointing at the folder «album».
 *
 * bka moved its photo folders (file-sync, 2026-12-20) out of the virtual root `bka-album` into
 * the real folder «album» (`folders/G8bkq7zkvHWDfXo60vdr`). The shared row `menuItems/album`
 * opens `/album/@TID@-album/c-album`, i.e. `bka-album`, which is now empty for bka.
 *
 * This does what the menu editor does on an edit (fork on edit, menu skill §2), the same way
 * `album_la21staefa` already points at a folder key:
 *  1. create `menuItems/album_bka`: a copy of `album` with tenants ['bka'], the new url and
 *     `forkedFrom: 'album'` (the name stays 'album', so `main_bka` needs no change);
 *  2. remove 'bka' from `menuItems/album.tenants`.
 * Both in one transaction. A re-run finds the fork and changes nothing.
 *
 * Usage:
 *   node scripts/fork-bka-album-menu.mjs            # dry run (default)
 *   node scripts/fork-bka-album-menu.mjs --apply    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const TENANT = 'bka';
const SOURCE_ID = 'album';
const FORK_ID = `album_${TENANT}`;
const ALBUM_FOLDER_KEY = 'G8bkq7zkvHWDfXo60vdr';
const NEW_URL = `/album/${ALBUM_FOLDER_KEY}/c-album`;

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const sourceRef = db.collection('menuItems').doc(SOURCE_ID);
  const forkRef = db.collection('menuItems').doc(FORK_ID);
  const folderSnap = await db.collection('folders').doc(ALBUM_FOLDER_KEY).get();
  if (!folderSnap.exists || !(folderSnap.get('tenants') ?? []).includes(TENANT)) {
    throw new Error(`folders/${ALBUM_FOLDER_KEY} is missing or not a ${TENANT} folder`);
  }

  await db.runTransaction(async (tx) => {
    const [source, fork] = await Promise.all([tx.get(sourceRef), tx.get(forkRef)]);
    if (fork.exists) {
      console.log(`menuItems/${FORK_ID} exists already (url ${fork.get('url')}): nothing to do.`);
      return;
    }
    if (!source.exists) throw new Error(`menuItems/${SOURCE_ID} is missing`);
    const data = source.data();
    if (data.name !== 'album') throw new Error(`menuItems/${SOURCE_ID} is named ${data.name}, expected album`);
    if (!(data.tenants ?? []).includes(TENANT)) throw new Error(`menuItems/${SOURCE_ID} has no tenant ${TENANT}`);

    const forkData = { ...data, tenants: [TENANT], url: NEW_URL, forkedFrom: SOURCE_ID };
    console.log(`create menuItems/${FORK_ID}:`, JSON.stringify(forkData));
    console.log(`menuItems/${SOURCE_ID}.tenants: ${JSON.stringify(data.tenants)} → without '${TENANT}'`);
    if (!apply) return;
    tx.create(forkRef, forkData);
    tx.update(sourceRef, { tenants: FieldValue.arrayRemove(TENANT) });
  });
  console.log(apply ? 'Applied.' : 'Dry run: nothing written. Re-run with --apply.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
