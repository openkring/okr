/**
 * TEST SEED (spec 1.205, image map section): the kring test page `imagemap-test` with the spec's two reference
 * cases («Haus A», «Virtueller Aussichtsturm»), reached through a new main-menu sub «Tests & Demos».
 *
 *   1. uploads the images and floor-plan PDFs to gs://<default bucket>/tenant/kring/test/imagemap/ (skips existing);
 *   2. appends the item `imagemap` to the `section_type` category (section picker);
 *   3. sets sections/imagemap-test-haus-a, sections/imagemap-test-aussichtsturm and pages/imagemap-test;
 *   4. sets menuItems «tests-demos» (sub) and «imagemap-test» (row), appends the sub to main_kring.
 *
 * The assets are copied from miete.boldern-tilia.ch for this test page only and are NOT in git; build them with
 * the recipe in spec 1.205 §11 (or ask for the scratchpad folder) and pass the folder with --assets.
 *
 * TIMING: the sections render only in a bundle that knows the type `imagemap`. Locally (`nx serve kring-app`)
 * that is now; in production only after the release. Until then pass --before-release: it skips steps 2 and 4
 * (the picker item and the menu rows), so nothing a production user sees points at the unknown type. The page
 * itself is reachable by its url only. Re-run without the flag after the release.
 *
 * Usage:
 *   node scripts/seed-imagemap-test-1205.mjs --assets <dir>             # dry run (default)
 *   node scripts/seed-imagemap-test-1205.mjs --assets <dir> --apply     # perform the writes
 *   node scripts/seed-imagemap-test-1205.mjs --skip-upload --apply      # documents only
 *   node scripts/seed-imagemap-test-1205.mjs --skip-upload --no-picker --apply
 *     # after a one-app release: the section_type category is shared by every tenant, so add the picker item
 *     # only once all apps run a bundle that knows `imagemap` (the next `release all`)
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 * Idempotent: fixed document ids, set() per document, children appended by membership; nothing is removed.
 */
import fs from 'node:fs';
import path from 'node:path';

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import {
  ASSETS, PAGE_ID, ROOT_MENU, ROW_MENU, SECTION_TYPE_CATEGORY, SUB_MENU, TENANT,
  aussichtsturmSection, hausASection, menuDocs, parseArgs, planCategory, planChildren, storagePath, testPage,
} from './seed-imagemap-test-1205.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply, assets, skipUpload, live, picker } = cli;
const tag = () => (apply ? '' : ' [dry run]');

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

// 1. assets
if (!skipUpload) {
  const bucket = getStorage().bucket();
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

// 2. section_type category
const cats = live && picker ? (await db.collection('categories').where('name', '==', SECTION_TYPE_CATEGORY).get()).docs : [];
if (!live || !picker) console.log(`${live ? '--no-picker' : '--before-release'}: section_type category left alone.`);
if (live && picker && cats.length === 0) console.log('WARN no category named section_type found');
for (const snap of cats) {
  const plan = planCategory({ ...snap.data(), id: snap.id });
  console.log(`[${plan.action.toUpperCase()}] categories/${snap.id} — ${plan.reason}${plan.action === 'update' ? tag() : ''}`);
  if (apply && plan.action === 'update') await snap.ref.update({ items: plan.items });
}

// 3. sections + page
const sections = [hausASection(), aussichtsturmSection()];
for (const s of sections) {
  const exists = (await db.collection('sections').doc(s.name).get()).exists;
  console.log(`[${exists ? 'UPDATE' : 'CREATE'}] sections/${s.name} «${s.title}» (${s.properties.areas.length} areas, panel ${s.properties.panel})${tag()}`);
  if (apply) await db.collection('sections').doc(s.name).set(s);
}
const page = testPage(sections.map((s) => s.name));
const pageExists = (await db.collection('pages').doc(PAGE_ID).get()).exists;
console.log(`[${pageExists ? 'UPDATE' : 'CREATE'}] pages/${PAGE_ID} «${page.title}» with ${page.sections.join(', ')}${tag()}`);
if (apply) await db.collection('pages').doc(PAGE_ID).set(page, { merge: true });

// 4. menu
if (!live) {
  console.log('--before-release: menu left alone.');
} else {
  const rootSnap = (await db.collection('menuItems').where('name', '==', ROOT_MENU).get()).docs.find((d) => (d.data().tenants ?? []).includes(TENANT));
  if (!rootSnap) {
    console.error(`menu '${ROOT_MENU}' not found for tenant '${TENANT}'`);
    process.exit(1);
  }
  const { sub, row } = menuDocs();
  for (const item of [row, sub]) {
    const snap = (await db.collection('menuItems').where('name', '==', item.name).get()).docs.find((d) => (d.data().tenants ?? []).includes(TENANT));
    const ref = snap?.ref ?? db.collection('menuItems').doc(item.name);
    const doc = item === sub && snap ? { ...item, menuItems: planChildren(snap.data().menuItems, ROW_MENU).menuItems } : item;
    console.log(`[${snap ? 'UPDATE' : 'CREATE'}] menuItems/${ref.id} (${item.action} «${item.label}»)${tag()}`);
    if (apply) await ref.set(doc, { merge: true });
  }
  const plan = planChildren(rootSnap.data().menuItems, SUB_MENU);
  console.log(`[${plan.action.toUpperCase()}] ${ROOT_MENU}: ${plan.action === 'skip' ? `lists ${SUB_MENU}` : `append ${SUB_MENU}`}${plan.action === 'update' ? tag() : ''}`);
  if (apply && plan.action === 'update') await rootSnap.ref.update({ menuItems: plan.menuItems });
}

console.log(`\nDone. Page: /private/${PAGE_ID}/c-contentpage`);
