#!/usr/bin/env node
// One-off: the context menu of the person list (`menuItems` name `c-persons`) needs `memberAdmin`, not `contentAdmin`.
// Its entries are mostly `memberAdmin`, so a member admin without `contentAdmin` had no «…» button at all.
// Catalogue counterpart: libs/tenant/util/src/lib/feature-blocks.ts.
// Dry run: node scripts/set-c-persons-role.mjs      Write: node scripts/set-c-persons-role.mjs --apply
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const apply = process.argv.includes('--apply');
initializeApp({ credential: applicationDefault(), projectId: 'bkaiser-org' });
const db = getFirestore();

const menus = await db.collection('menuItems').where('name', '==', 'c-persons').get();
for (const doc of menus.docs) {
  const { roleNeeded, tenants } = doc.data();
  if (roleNeeded !== 'contentAdmin') {
    console.log(`${doc.id}: roleNeeded is '${roleNeeded}', left unchanged`);
    continue;
  }
  console.log(`${doc.id} [${tenants.join(', ')}]: contentAdmin -> memberAdmin${apply ? '' : ' (dry run)'}`);
  if (apply) await doc.ref.update({ roleNeeded: 'memberAdmin' });
}

const users = await db.collection('users').get();
const count = (test) => users.docs.filter((d) => !d.data().isArchived && test(d.data().roles ?? {})).length;
console.log('users who gain the menu:', count((r) => r.memberAdmin && !r.contentAdmin && !r.admin));
// the button also needs privileged or memberAdmin, so a plain contentAdmin never had it
console.log('users who lose the menu:', count((r) => r.contentAdmin && r.privileged && !r.memberAdmin && !r.admin));
