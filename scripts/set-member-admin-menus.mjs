#!/usr/bin/env node
// One-off: the context menus of the person, org and personal-relation lists need `memberAdmin`, not `contentAdmin`.
// They hold `memberAdmin` entries, so a member admin without `contentAdmin` had no «…» button at all.
// `org-add` is an entry, not a menu: OrgStore.add needs `memberAdmin`, so `contentAdmin` hid it from those who may add.
// Catalogue counterpart: libs/tenant/util/src/lib/feature-blocks.ts. Idempotent.
// Dry run: node scripts/set-member-admin-menus.mjs      Write: node scripts/set-member-admin-menus.mjs --apply
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const MENUS = ['c-persons', 'c-orgs', 'c-prel', 'org-add'];
const apply = process.argv.includes('--apply');
initializeApp({ credential: applicationDefault(), projectId: 'bkaiser-org' });
const db = getFirestore();

const menus = await db.collection('menuItems').where('name', 'in', MENUS).get();
for (const doc of menus.docs) {
  const { roleNeeded, tenants } = doc.data();
  if (roleNeeded !== 'contentAdmin') {
    console.log(`${doc.id}: roleNeeded is '${roleNeeded}', left unchanged`);
    continue;
  }
  console.log(`${doc.id} [${tenants.join(', ')}]: contentAdmin -> memberAdmin${apply ? '' : ' (dry run)'}`);
  if (apply) await doc.ref.update({ roleNeeded: 'memberAdmin' });
}
