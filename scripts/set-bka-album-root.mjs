/**
 * ONE-TIME DATA FIX — sets `websites/bka.albumRootKey` to the folder «album» (spec bka-website-cms §5.1).
 *
 * Since 2026-12-20 the site's album root lives on the websites doc: the website render reads it (it wins over the
 * template manifest's `folderGalleries.root`), and the app and file-sync refuse folder names below it that are no
 * valid page address (`safari_sambia`). Without the field the render falls back to the manifest root and nothing
 * checks the names.
 *
 * Usage:
 *   node scripts/set-bka-album-root.mjs            # dry run (default)
 *   node scripts/set-bka-album-root.mjs --apply    # perform the write
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TENANT = 'bka';
const SITE_ID = 'bka';
const ALBUM_FOLDER_KEY = 'G8bkq7zkvHWDfXo60vdr';
const VALID_NAME = /^[A-Za-z0-9-]+$/;

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const siteRef = db.collection('websites').doc(SITE_ID);
  const [site, root] = await Promise.all([siteRef.get(), db.collection('folders').doc(ALBUM_FOLDER_KEY).get()]);
  if (!site.exists || !(site.get('tenants') ?? []).includes(TENANT)) throw new Error(`websites/${SITE_ID} is missing or not a ${TENANT} site`);
  if (!root.exists || !(root.get('tenants') ?? []).includes(TENANT)) throw new Error(`folders/${ALBUM_FOLDER_KEY} is missing or not a ${TENANT} folder`);
  if (site.get('albumRootKey') === ALBUM_FOLDER_KEY) {
    console.log(`websites/${SITE_ID}.albumRootKey is ${ALBUM_FOLDER_KEY} already: nothing to do.`);
    return;
  }

  // the names below the root that the website would refuse (folderSlugInvalid): rename them before publishing
  const folders = (await db.collection('folders').where('tenants', 'array-contains', TENANT).get()).docs
    .map((d) => ({ okey: d.id, name: d.get('name') ?? '', parent: (d.get('parents') ?? [])[0], isArchived: d.get('isArchived') === true }))
    .filter((f) => !f.isArchived);
  const byKey = new Map(folders.map((f) => [f.okey, f]));
  const inAlbum = (f) => {
    const seen = new Set();
    for (let p = f.parent; p && !seen.has(p); p = byKey.get(p)?.parent) {
      if (p === ALBUM_FOLDER_KEY) return true;
      seen.add(p);
    }
    return false;
  };
  const bad = folders.filter((f) => inAlbum(f) && !VALID_NAME.test(f.name)).map((f) => f.name);
  if (bad.length) console.log(`Folder names in the album that the website refuses: ${bad.join(', ')}`);

  console.log(`websites/${SITE_ID}.albumRootKey: ${JSON.stringify(site.get('albumRootKey') ?? null)} → ${ALBUM_FOLDER_KEY}`);
  if (!apply) {
    console.log('Dry run: nothing written. Re-run with --apply.');
    return;
  }
  await siteRef.update({ albumRootKey: ALBUM_FOLDER_KEY });
  console.log('Applied.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
