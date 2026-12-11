/**
 * ONE-TIME DATA FIX (la21staefa, 2026-12-11) — moves the photos of a website gallery into the album
 * and points the app's «Album» menu at the album root.
 *
 * WHY: the website pages copied from www.la21staefa.ch (1.165) carry their photos as bare Storage
 * objects under `tenant/la21staefa/page/<page>/`. No `docs` record points at them
 * (`documentKey: ''`), so they are in no folder: neither the app's album nor file-sync sees them.
 * And the catalogue menu item `album` opens `/album/@TID@-album`, i.e. folder `la21staefa-album`,
 * which does not exist — the tenant's album root is the file-sync-created folder `album`
 * (random okey), with the year folders under it.
 *
 * Runs (all applied 2026-12-11):
 *   --section=la21staefa_mittsommerfeier_s02              --folder=2026/20260621jubilaeum
 *   --section=la21staefa_btvzbauteilezur_content_s30      --folder=2026/20260225kreislaufwirtschaft
 *   --section=la21staefa_reparaturcafest_content_slider   --folder=2023/reparatur-kafi
 *
 * WHAT IT DOES
 * 1. Resolves `--folder` (a path below the album root, by folder name) and creates the folders
 *    that are missing — the same record the app / file-sync creates.
 * 2. For each loose image of the section's gallery blocks: download it, SHA-256 it, copy it to the
 *    regular document path `tenant/la21staefa/document/<sha>/<name>` (WordPress suffixes
 *    `-1024x768` / `-scaled` dropped from the name) and create `docs/<sha>` in that folder — the
 *    same record an upload would create (`buildUploadedDocument`). A doc that already exists only
 *    gets the folder added.
 * 3. Rewrites the gallery: each image's `url` → the document path, `documentKey` → the doc okey.
 *    The website (next publish) and the album then show the same files.
 * 4. Forks the menu item `album` for la21staefa exactly like MenuService.fork() (copy
 *    `album_la21staefa` with `forkedFrom: 'album'`, la21staefa removed from the shared doc's
 *    tenants) with url `/album/<album root okey>/c-album`. Idempotent.
 *
 * NOT DONE: the old Storage objects stay (nothing references them afterwards; delete by hand if
 * wanted). The website must be re-published for the new image URLs to go live.
 *
 * Usage (bundled first: the repo runs .ts scripts as ESM, where extension-less imports fail):
 *   pnpm exec esbuild scripts/la21staefa-gallery-to-album.ts --bundle --platform=node \
 *     --packages=external --tsconfig=tsconfig.base.json --format=cjs \
 *     --outfile=dist/scripts/la21staefa-gallery-to-album.cjs
 *   node dist/scripts/la21staefa-gallery-to-album.cjs --section=<id> --folder=<yyyy>/<name>          # dry run
 *   node dist/scripts/la21staefa-gallery-to-album.cjs --section=<id> --folder=<yyyy>/<name> --apply  # write
 *
 * Idempotent: a second run finds the gallery already rewritten and the folders and fork present.
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { createHash } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getDownloadURL, getStorage } from 'firebase-admin/storage';
import { buildUploadedDocument, contentDocumentPath, getDocumentIndex } from '@okr/content-document-util';
import { resolveMimeType } from '@okr/shared-util-core';
import type { DocumentModel } from '@okr/shared-models';

const TENANT = 'la21staefa';
const ALBUM_ROOT = 'oCbkzHy4QCyzpPIISXp9';       // folders: album (la21staefa)
const AUTHOR = { personKey: 'kaiser', firstName: 'Bruno', lastName: 'Kaiser' };
const TODAY = '20261211';

const arg = (name: string): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
const apply = process.argv.includes('--apply');

interface GalleryImage { url: string; documentKey: string; altText: string; [k: string]: unknown }
interface Block { type: string; images?: GalleryImage[]; [k: string]: unknown }

/** `x-1024x768.jpg` → `x.jpg`, `L1002947-scaled.jpg` → `L1002947.jpg` */
function cleanName(path: string): string {
  return (path.split('/').pop() ?? path).replace(/-(\d+x\d+|scaled)(\.[a-z]+)$/i, '$2');
}

/** The okey of `album/<path>`, creating missing folders (dry run: a placeholder per missing folder). */
async function resolveFolder(db: Firestore, path: string): Promise<string> {
  const all = await db.collection('folders').where('tenants', 'array-contains', TENANT).get();
  const live = all.docs.filter((d) => !d.get('isArchived'));
  const root = live.find((d) => d.id === ALBUM_ROOT);
  if (!root) throw new Error(`album root ${ALBUM_ROOT} missing/archived`);
  let parent = ALBUM_ROOT;
  let shown = 'album';
  for (const name of path.split('/').filter(Boolean)) {
    shown += `/${name}`;
    const hits = live.filter((d) => d.get('name') === name && (d.get('parents') ?? [])[0] === parent);
    if (hits.length > 1) throw new Error(`${shown}: ${hits.length} folders with that name`);
    if (hits.length === 1) { parent = hits[0].id; console.log(`  folder  ${shown} = ${parent}`); continue; }
    const ref = db.collection('folders').doc();
    console.log(`  folder  ${shown} — create ${apply ? ref.id : '(new)'}`);
    if (apply) {
      await ref.create({
        name, title: name, description: '', parents: [parent], membersMayUpload: false, ownerKey: AUTHOR.personKey,
        coverDocumentKey: '', matrixRoomId: '', tags: '', tenants: [TENANT], isArchived: false, index: `n:${name}`,
      });
    }
    parent = apply ? ref.id : `new:${shown}`;
  }
  return parent;
}

async function main(): Promise<void> {
  const sectionKey = arg('section');
  const folderPath = arg('folder');
  if (!sectionKey || !folderPath) throw new Error('usage: --section=<id> --folder=<yyyy>/<name> [--apply]');
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
  const db = getFirestore();
  const bucket = getStorage().bucket();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${sectionKey} → album/${folderPath}\n`);

  const sectionRef = db.collection('sections').doc(sectionKey);
  const section = await sectionRef.get();
  if (!section.exists || !(section.get('tenants') as string[]).includes(TENANT)) throw new Error(`${sectionKey}: no ${TENANT} section`);
  const blocks = (section.get('properties.blocks') ?? []) as Block[];
  if (!blocks.some((b) => b.type === 'gallery' && b.images?.length)) throw new Error(`${sectionKey}: no gallery block`);

  const folderKey = await resolveFolder(db, folderPath);

  let created = 0, foldered = 0, rewritten = 0, done = 0;
  const next: Block[] = [];
  for (const block of blocks) {
    if (block.type !== 'gallery' || !block.images?.length) { next.push(block); continue; }
    const images: GalleryImage[] = [];
    for (const img of block.images) {
      const loose = !img.documentKey && img.url.startsWith(`tenant/${TENANT}/`) && !img.url.startsWith(`tenant/${TENANT}/document/`);
      if (!loose) { images.push(img); done++; continue; }
      const [bytes] = await bucket.file(img.url).download();
      const sha = createHash('sha256').update(bytes).digest('hex');
      const fileName = cleanName(img.url);
      const mimeType = resolveMimeType(fileName, '');
      const fullPath = contentDocumentPath(TENANT, sha, fileName);
      const docRef = db.collection('docs').doc(sha);
      const existing = await docRef.get();

      if (existing.exists) {
        const keys = (existing.get('folderKeys') ?? []) as string[];
        if (!keys.includes(folderKey)) {
          foldered++;
          console.log(`  + folder  ${sha.slice(0, 12)} ${fileName}`);
          if (apply) {
            const nextKeys = [...keys, folderKey];
            await docRef.update({ folderKeys: nextKeys, index: getDocumentIndex({ ...(existing.data() as DocumentModel), folderKeys: nextKeys }) });
          }
        }
        images.push({ ...img, url: existing.get('fullPath') as string, documentKey: sha });
      } else {
        created++;
        console.log(`  + doc     ${sha.slice(0, 12)} ${fileName} (${bytes.length} B)`);
        let url = '';
        if (apply) {
          await bucket.file(img.url).copy(bucket.file(fullPath));
          await bucket.file(fullPath).setMetadata({ contentType: mimeType });
          url = await getDownloadURL(bucket.file(fullPath));
        }
        const doc = buildUploadedDocument({
          tenantId: TENANT, fullPath, fileName, mimeType, size: bytes.length, hash: sha,
          url, folderKeys: [folderKey], author: AUTHOR, today: TODAY,
        });
        doc.altText = img.altText || doc.altText;
        doc.index = getDocumentIndex(doc);
        const { okey: _okey, ...data } = doc;
        if (apply) await docRef.create(JSON.parse(JSON.stringify(data)));
        images.push({ ...img, url: fullPath, documentKey: sha });
      }
      rewritten++;
    }
    next.push({ ...block, images });
  }
  console.log(`\n  docs created ${created} · folder added ${foldered} · gallery images rewritten ${rewritten} · already done ${done}`);
  if (apply && rewritten > 0) await sectionRef.update({ 'properties.blocks': next });

  // menu fork
  const forkRef = db.collection('menuItems').doc(`album_${TENANT}`);
  const fork = await forkRef.get();
  const menuUrl = `/album/${ALBUM_ROOT}/c-album`;
  if (fork.exists) {
    console.log(`\n  menu: album_${TENANT} exists (url ${fork.get('url')})${fork.get('url') === menuUrl ? '' : ' → set url'}`);
    if (apply && fork.get('url') !== menuUrl) await forkRef.update({ url: menuUrl });
  } else {
    const shared = await db.collection('menuItems').doc('album').get();
    if (!shared.exists) throw new Error('menuItems/album missing');
    console.log(`\n  menu: fork album → album_${TENANT}, url ${menuUrl}`);
    if (apply) {
      await forkRef.create({ ...shared.data(), tenants: [TENANT], url: menuUrl, forkedFrom: 'album' });
      await shared.ref.update({ tenants: FieldValue.arrayRemove(TENANT) });
    }
  }
  console.log(apply ? '\nDone. Re-publish the la21staefa website.' : '\nDry run — nothing written. Re-run with --apply.');
}

main().catch((e) => { console.error(e); process.exit(1); });
