/**
 * ONE-TIME DATA FIX (la21staefa, 2026-12-11) — moves the Mittsommerfeier photos into the album and
 * points the app's «Album» menu at the album root.
 *
 * WHY: the 28 photos of the website page «LA21 Mittsommerfeier 2026 & 25 Jahre Jubiläum»
 * (pages/la21staefa_mittsommerfeier, gallery block of sections/la21staefa_mittsommerfeier_s02) were
 * copied from www.la21staefa.ch (1.165) as bare Storage objects under
 * `tenant/la21staefa/page/la21staefa_mittsommerfeier/`. No `docs` record points at them
 * (`documentKey: ''`), so they are in no folder: neither the app's album nor file-sync sees them.
 * And the catalogue menu item `album` opens `/album/@TID@-album`, i.e. folder `la21staefa-album`,
 * which does not exist — the tenant's album root is the file-sync-created folder `album`
 * (random okey), with the year folders 2024 / 2025 / 2026 under it.
 *
 * WHAT IT DOES
 * 1. For each gallery image: download it, SHA-256 it, copy it to the regular document path
 *    `tenant/la21staefa/document/<sha>/<name>.jpg` (the WordPress size suffix `-1024x768` is
 *    dropped from the name) and create `docs/<sha>` in folder album/2026/20260621jubilaeum — the
 *    same record an upload / file-sync would create (`buildUploadedDocument`). A doc that already
 *    exists only gets the folder added.
 * 2. Rewrites the gallery: each image's `url` → the document path, `documentKey` → the doc okey.
 *    The website (next publish) and the album then show the same files.
 * 3. Forks the menu item `album` for la21staefa exactly like MenuService.fork() (copy
 *    `album_la21staefa` with `forkedFrom: 'album'`, la21staefa removed from the shared doc's
 *    tenants) with url `/album/<album root okey>/c-album`.
 *
 * NOT DONE: the old Storage objects stay (nothing references them afterwards; delete by hand if
 * wanted). The website must be re-published for the new image URLs to go live.
 *
 * Usage (bundled first: the repo runs .ts scripts as ESM, where extension-less imports fail):
 *   pnpm exec esbuild scripts/la21staefa-mittsommerfeier-to-album.ts --bundle --platform=node \
 *     --packages=external --tsconfig=tsconfig.base.json --format=cjs \
 *     --outfile=dist/scripts/la21staefa-mittsommerfeier-to-album.cjs
 *   node dist/scripts/la21staefa-mittsommerfeier-to-album.cjs            # dry run (default)
 *   node dist/scripts/la21staefa-mittsommerfeier-to-album.cjs --apply    # write
 *
 * Idempotent: a second run finds the gallery already rewritten and the fork present.
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { createHash } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getDownloadURL, getStorage } from 'firebase-admin/storage';
import { buildUploadedDocument, contentDocumentPath, getDocumentIndex } from '@okr/content-document-util';
import type { DocumentModel } from '@okr/shared-models';

const TENANT = 'la21staefa';
const SECTION = 'la21staefa_mittsommerfeier_s02';
const OLD_PREFIX = `tenant/${TENANT}/page/la21staefa_mittsommerfeier/`;
const ALBUM_ROOT = 'oCbkzHy4QCyzpPIISXp9';       // folders: album (la21staefa)
const TARGET_FOLDER = 'cAGeB0SAfoOFucHAIDQc';    // folders: album/2026/20260621jubilaeum
const AUTHOR = { personKey: 'kaiser', firstName: 'Bruno', lastName: 'Kaiser' };
const TODAY = '20261211';

const apply = process.argv.includes('--apply');

interface GalleryImage { url: string; documentKey: string; altText: string; [k: string]: unknown }
interface Block { type: string; images?: GalleryImage[]; [k: string]: unknown }

/** `la21-Mittsommerfeier_2026-28-1024x768.jpg` → `la21-Mittsommerfeier_2026-28.jpg` */
function cleanName(path: string): string {
  return (path.split('/').pop() ?? path).replace(/-\d+x\d+(\.[a-z]+)$/i, '$1');
}

async function main(): Promise<void> {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
  const db = getFirestore();
  const bucket = getStorage().bucket();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${TENANT} Mittsommerfeier → album\n`);

  for (const key of [ALBUM_ROOT, TARGET_FOLDER]) {
    const f = await db.collection('folders').doc(key).get();
    if (!f.exists || !(f.get('tenants') as string[]).includes(TENANT) || f.get('isArchived')) throw new Error(`folder ${key} missing/archived`);
  }

  // 1 + 2: documents and gallery
  const sectionRef = db.collection('sections').doc(SECTION);
  const section = await sectionRef.get();
  const blocks = (section.get('properties.blocks') ?? []) as Block[];
  const gallery = blocks.find((b) => b.type === 'gallery');
  if (!gallery?.images?.length) throw new Error(`${SECTION}: no gallery block`);

  let created = 0, foldered = 0, rewritten = 0, done = 0;
  const images: GalleryImage[] = [];
  for (const img of gallery.images) {
    if (!img.url.startsWith(OLD_PREFIX)) { images.push(img); done++; continue; }
    const [bytes] = await bucket.file(img.url).download();
    const sha = createHash('sha256').update(bytes).digest('hex');
    const fileName = cleanName(img.url);
    const fullPath = contentDocumentPath(TENANT, sha, fileName);
    const docRef = db.collection('docs').doc(sha);
    const existing = await docRef.get();

    if (existing.exists) {
      const keys = (existing.get('folderKeys') ?? []) as string[];
      if (!keys.includes(TARGET_FOLDER)) {
        foldered++;
        console.log(`  + folder  ${sha.slice(0, 12)} ${fileName}`);
        if (apply) {
          const next = [...keys, TARGET_FOLDER];
          await docRef.update({ folderKeys: next, index: getDocumentIndex({ ...(existing.data() as DocumentModel), folderKeys: next }) });
        }
      }
      images.push({ ...img, url: existing.get('fullPath') as string, documentKey: sha });
    } else {
      created++;
      console.log(`  + doc     ${sha.slice(0, 12)} ${fileName} (${bytes.length} B)`);
      let url = '';
      if (apply) {
        await bucket.file(img.url).copy(bucket.file(fullPath));
        await bucket.file(fullPath).setMetadata({ contentType: 'image/jpeg' });
        url = await getDownloadURL(bucket.file(fullPath));
      }
      const doc = buildUploadedDocument({
        tenantId: TENANT, fullPath, fileName, mimeType: 'image/jpeg', size: bytes.length, hash: sha,
        url, folderKeys: [TARGET_FOLDER], author: AUTHOR, today: TODAY,
      });
      doc.altText = img.altText || doc.altText;
      doc.index = getDocumentIndex(doc);
      const { okey: _okey, ...data } = doc;
      if (apply) await docRef.create(JSON.parse(JSON.stringify(data)));
      images.push({ ...img, url: fullPath, documentKey: sha });
    }
    rewritten++;
  }
  console.log(`\n  docs created ${created} · folder added ${foldered} · gallery images rewritten ${rewritten} · already done ${done}`);
  if (apply && rewritten > 0) {
    const next = blocks.map((b) => (b === gallery ? { ...b, images } : b));
    await sectionRef.update({ 'properties.blocks': next });
  }

  // 3: menu fork
  const forkRef = db.collection('menuItems').doc(`album_${TENANT}`);
  const fork = await forkRef.get();
  const url = `/album/${ALBUM_ROOT}/c-album`;
  if (fork.exists) {
    console.log(`\n  menu: album_${TENANT} exists (url ${fork.get('url')})${fork.get('url') === url ? '' : ' → set url'}`);
    if (apply && fork.get('url') !== url) await forkRef.update({ url });
  } else {
    const shared = await db.collection('menuItems').doc('album').get();
    if (!shared.exists) throw new Error('menuItems/album missing');
    console.log(`\n  menu: fork album → album_${TENANT}, url ${url}`);
    if (apply) {
      await forkRef.create({ ...shared.data(), tenants: [TENANT], url, forkedFrom: 'album' });
      await shared.ref.update({ tenants: FieldValue.arrayRemove(TENANT) });
    }
  }
  console.log(apply ? '\nDone. Re-publish the la21staefa website.' : '\nDry run — nothing written. Re-run with --apply.');
}

main().catch((e) => { console.error(e); process.exit(1); });
