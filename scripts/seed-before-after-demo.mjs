/**
 * DEMO SEED (before/after section): the kring page `before-after-demo` with the Blatten landslide pictures, once
 * with a horizontal and once with a vertical slider, reached through the main-menu sub «Tests & Demos».
 *
 *   1. uploads the two pictures to gs://<default bucket>/tenant/kring/test/before-after/ (skips existing) and the
 *      section icon to logo/section/before-after.svg (always; it is small) plus its `icons` record (set `section`);
 *   2. appends the item `before-after` to the `section_type` category (section picker);
 *   3. sets sections/before-after-demo-horizontal, sections/before-after-demo-vertical and pages/before-after-demo;
 *   4. sets menuItems «before-after-demo» (row) and appends it to «tests-demos».
 *
 * The pictures are NOT in git; pass their folder with --assets (files blatten-before.png, blatten-after.png).
 *
 * TIMING: the sections render only in a bundle that knows the type `before-after`. Locally (`nx serve kring-app`)
 * that is now; in production only after the release. Until then pass --before-release: it skips steps 2 and 4,
 * so nothing a production user sees points at the unknown type. Re-run with --skip-upload after the release
 * (with --no-picker after a one-app release: the section_type category is shared by every tenant).
 *
 * Usage:
 *   node scripts/seed-before-after-demo.mjs --assets ~/Desktop                    # dry run (default)
 *   node scripts/seed-before-after-demo.mjs --assets ~/Desktop --before-release --apply
 *   node scripts/seed-before-after-demo.mjs --skip-upload --apply                 # after `release all`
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
  ASSETS, ICON_FILE, ICON_PATH, PAGE_ID, ROOT_MENU, ROW_MENU, SECTION_TYPE_CATEGORY, SUB_MENU, TENANT,
  demoPage, horizontalSection, iconDoc, menuRow, parseArgs, planCategory, planChildren, storagePath, verticalSection,
} from './seed-before-after-demo.logic.mjs';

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

// 1. assets + icon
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
const svg = fs.readFileSync(ICON_FILE);
console.log(`[UPLOAD] ${ICON_FILE} -> gs://${bucket.name}/${ICON_PATH}${tag()}`);
if (apply) await bucket.file(ICON_PATH).save(svg, { contentType: 'image/svg+xml', resumable: false });
const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const iconSnap = (await db.collection('icons').where('name', '==', 'before-after').where('type', '==', 'section').get()).docs[0];
const iconRef = iconSnap?.ref ?? db.collection('icons').doc();
console.log(`[${iconSnap ? 'UPDATE' : 'CREATE'}] icons/${iconRef.id} (section/before-after)${tag()}`);
if (apply) await iconRef.set(iconDoc(svg.length, today), { merge: true });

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
const sections = [horizontalSection(), verticalSection()];
for (const s of sections) {
  const exists = (await db.collection('sections').doc(s.name).get()).exists;
  console.log(`[${exists ? 'UPDATE' : 'CREATE'}] sections/${s.name} «${s.title}» (${s.properties.orientation})${tag()}`);
  if (apply) await db.collection('sections').doc(s.name).set(s);
}
const page = demoPage(sections.map((s) => s.name));
const pageExists = (await db.collection('pages').doc(PAGE_ID).get()).exists;
console.log(`[${pageExists ? 'UPDATE' : 'CREATE'}] pages/${PAGE_ID} «${page.title}» with ${page.sections.join(', ')}${tag()}`);
if (apply) await db.collection('pages').doc(PAGE_ID).set(page, { merge: true });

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
