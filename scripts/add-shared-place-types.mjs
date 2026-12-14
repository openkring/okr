#!/usr/bin/env node
/**
 * Appends the shared-place hierarchy types (spec 1.229) to the `location_type` category:
 * continent, country, region, district, locality. (`city` already exists.)
 *
 * Only MISSING items are appended; existing items are never touched or reordered.
 * Dry run by default (read-only). `--write` applies.
 *
 * Icon names exist in the `icons` set (checked against .claude/skills/icons/references/icon-names.txt).
 *
 * Usage:
 *   node scripts/add-shared-place-types.mjs           # dry run
 *   node scripts/add-shared-place-types.mjs --write   # apply
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const isWrite = process.argv.slice(2).includes('--write');
const CATEGORY_ID = 'h0xyfjatbx8bawp1z87t'; // categories/<id> with name 'location_type'

const NEW_ITEMS = [
  { icon: 'globe', name: 'continent' },
  { icon: 'flag', name: 'country' },
  { icon: 'map', name: 'region' },
  { icon: 'grid', name: 'district' },
  { icon: 'home', name: 'locality' },
];

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const ref = db.collection('categories').doc(CATEGORY_ID);
const snap = await ref.get();
if (!snap.exists) {
  console.error(`ERROR: categories/${CATEGORY_ID} not found.`);
  process.exit(1);
}
const data = snap.data();
if (data.name !== 'location_type') {
  console.error(`ERROR: categories/${CATEGORY_ID} is '${data.name}', expected 'location_type'.`);
  process.exit(1);
}
const items = Array.isArray(data.items) ? data.items : [];
const existing = new Set(items.map((i) => i.name));
const missing = NEW_ITEMS.filter((i) => !existing.has(i.name));

console.log(`location_type has ${items.length} items: ${items.map((i) => i.name).join(', ')}`);
if (missing.length === 0) {
  console.log('Nothing to add.');
  process.exit(0);
}
console.log(`${isWrite ? 'Adding' : 'Would add'}: ${missing.map((i) => `${i.name} (${i.icon})`).join(', ')}`);
if (!isWrite) {
  console.log('Dry run — pass --write to apply.');
  process.exit(0);
}
await ref.update({ items: [...items, ...missing] });
console.log('Done.');
