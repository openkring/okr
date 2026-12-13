/**
 * DEMO SEED (before/after block): the kring page `before-after-demo` with one article that shows the Blatten
 * landslide pictures in two before/after blocks, a horizontal and a vertical slider, reached through the main-menu
 * sub «Tests & Demos».
 *
 *   1. uploads the two pictures to gs://<default bucket>/tenant/kring/test/before-after/ (skips existing);
 *   2. sets sections/before-after-demo (an article) and pages/before-after-demo;
 *   3. removes what an earlier run wrote while before/after was a section type: sections/before-after-demo-
 *      {horizontal,vertical}, the section icon logo/section/before-after.svg and its `icons` record;
 *   4. sets menuItems «before-after-demo» (row) and appends it to «tests-demos».
 *
 * The pictures are NOT in git; pass their folder with --assets (files blatten-before.png, blatten-after.png).
 *
 * TIMING: the blocks render only in a bundle that knows the block type `before-after` (an older one shows
 * «Unbekannter Block»). Locally (`nx serve kring-app`) that is now; in production only after the release. Until then
 * pass --before-release: it skips step 4. Re-run with --skip-upload after the release.
 *
 * Usage:
 *   node scripts/seed-before-after-demo.mjs --assets ~/Desktop                    # dry run (default)
 *   node scripts/seed-before-after-demo.mjs --assets ~/Desktop --before-release --apply
 *   node scripts/seed-before-after-demo.mjs --skip-upload --apply                 # after `release all`
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 * Idempotent: fixed document ids, set() per document, children appended by membership.
 */
import fs from 'node:fs';
import path from 'node:path';

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import {
  ASSETS, OBSOLETE_ICON_PATH, OBSOLETE_SECTIONS, PAGE_ID, ROOT_MENU, ROW_MENU, SECTION_ID, SUB_MENU, TENANT,
  demoArticle, demoPage, menuRow, parseArgs, planChildren, storagePath,
} from './seed-before-after-demo.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply, assets, skipUpload, live } = cli;
const tag = () => (apply ? '' : ' [dry run]');

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

// 1. assets
const bucket = getStorage().bucket();
if (!skipUpload) {
  const missing = ASSETS.filter(([f]) => !fs.existsSync(path.join(assets, f))).map(([f]) => f);
  if (missing.length) {
    console.error(`missing in ${assets}: ${missing.join(', ')}`);
    process.exit(1);
  }
  for (const [file, contentType] of ASSETS) {
    const dest = storagePath(file);
    const [exists] = await bucket.file(dest).exists();
    if (exists) {
      console.log(`[SKIP] gs://${bucket.name}/${dest} exists`);
      continue;
    }
    console.log(`[UPLOAD] ${file} -> gs://${bucket.name}/${dest} (${contentType})${tag()}`);
    if (apply) await bucket.file(dest).save(fs.readFileSync(path.join(assets, file)), { contentType, resumable: false });
  }
}
// 2. article + page
const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const article = demoArticle(today);
const articleExists = (await db.collection('sections').doc(SECTION_ID).get()).exists;
console.log(`[${articleExists ? 'UPDATE' : 'CREATE'}] sections/${SECTION_ID} «${article.title}» (${article.properties.blocks.length} blocks)${tag()}`);
if (apply) await db.collection('sections').doc(SECTION_ID).set(article);
const page = demoPage([SECTION_ID]);
const pageExists = (await db.collection('pages').doc(PAGE_ID).get()).exists;
console.log(`[${pageExists ? 'UPDATE' : 'CREATE'}] pages/${PAGE_ID} «${page.title}» with ${page.sections.join(', ')}${tag()}`);
if (apply) await db.collection('pages').doc(PAGE_ID).set(page, { merge: true });

// 3. what the section-type version of this seed wrote
for (const id of OBSOLETE_SECTIONS) {
  const snap = await db.collection('sections').doc(id).get();
  if (!snap.exists) continue;
  console.log(`[DELETE] sections/${id}${tag()}`);
  if (apply) await snap.ref.delete();
}
for (const snap of (await db.collection('icons').where('name', '==', 'before-after').where('type', '==', 'section').get()).docs) {
  console.log(`[DELETE] icons/${snap.id} (section/before-after)${tag()}`);
  if (apply) await snap.ref.delete();
}
const [iconExists] = await bucket.file(OBSOLETE_ICON_PATH).exists();
if (iconExists) {
  console.log(`[DELETE] gs://${bucket.name}/${OBSOLETE_ICON_PATH}${tag()}`);
  if (apply) await bucket.file(OBSOLETE_ICON_PATH).delete();
}

// 4. menu
if (!live) {
  console.log('--before-release: menu left alone.');
} else {
  const subSnap = (await db.collection('menuItems').where('name', '==', SUB_MENU).get()).docs.find((d) => (d.data().tenants ?? []).includes(TENANT));
  if (!subSnap) {
    console.error(`menu '${SUB_MENU}' not found for tenant '${TENANT}' (run seed-imagemap-test-1205.mjs first, it creates it under ${ROOT_MENU})`);
    process.exit(1);
  }
  const row = menuRow();
  const rowSnap = (await db.collection('menuItems').where('name', '==', ROW_MENU).get()).docs.find((d) => (d.data().tenants ?? []).includes(TENANT));
  const rowRef = rowSnap?.ref ?? db.collection('menuItems').doc(ROW_MENU);
  console.log(`[${rowSnap ? 'UPDATE' : 'CREATE'}] menuItems/${rowRef.id} (navigate «${row.label}»)${tag()}`);
  if (apply) await rowRef.set(row, { merge: true });
  const plan = planChildren(subSnap.data().menuItems, ROW_MENU);
  console.log(`[${plan.action.toUpperCase()}] ${SUB_MENU}: ${plan.action === 'skip' ? `lists ${ROW_MENU}` : `append ${ROW_MENU}`}${plan.action === 'update' ? tag() : ''}`);
  if (apply && plan.action === 'update') await subSnap.ref.update({ menuItems: plan.menuItems });
}

console.log(`\nDone. Page: /private/${PAGE_ID}/c-contentpage`);
