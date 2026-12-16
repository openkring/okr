#!/usr/bin/env node
/**
 * Appends the org type `party` (Politische Partei) to the `org_type` category, before `other`.
 *
 * Only adds the item when it is missing; existing items are never changed.
 * Dry run by default (read-only). `--write` applies.
 * Run it after the app release that ships `@subject/org/feature.org_type.party.label`,
 * otherwise the select shows the raw key.
 *
 * Usage:
 *   node scripts/add-org-type-party.mjs           # dry run
 *   node scripts/add-org-type-party.mjs --write   # apply
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const isWrite = process.argv.slice(2).includes('--write');
const CATEGORY_ID = '2e3jk30hn3racnxo8i1f'; // categories/<id> with name 'org_type'
const NEW_ITEM = { icon: 'vote', name: 'party' };

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const ref = db.collection('categories').doc(CATEGORY_ID);

await db.runTransaction(async (tx) => {
  const data = (await tx.get(ref)).data();
  if (data?.name !== 'org_type') throw new Error(`categories/${CATEGORY_ID} is '${data?.name}', expected 'org_type'.`);
  const items = data.items ?? [];
  console.log(`org_type has: ${items.map((i) => i.name).join(', ')}`);
  if (items.some((i) => i.name === NEW_ITEM.name)) {
    console.log('Nothing to add.');
    return;
  }
  const at = items.findIndex((i) => i.name === 'other');
  const next = at < 0 ? [...items, NEW_ITEM] : [...items.slice(0, at), NEW_ITEM, ...items.slice(at)];
  console.log(`${isWrite ? 'Writing' : 'Would write'}: ${next.map((i) => i.name).join(', ')}`);
  if (isWrite) tx.update(ref, { items: next });
  else console.log('Dry run — pass --write to apply.');
});
