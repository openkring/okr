/**
 * ONE-TIME DATA FIX — gives bka a main-menu row «Geschenke» that opens the transfer list
 * (all transfers of bka are of type `gift`).
 *
 *  1. create `menuItems/gifts_bka` (name `gifts`, tenants ['bka']), opening `/transfer/all/c-transfers`;
 *  2. insert `gifts` into `main_bka.menuItems`, right after `album`.
 *
 * The row is tenant-authored: no feature block declares `gifts`, so a picker save neither moves nor
 * removes it. The catalogue row `transfer-all` below «Ressourcen» stays. The label is plain text, not
 * an i18n key, so no release is needed. `resourceAdmin` matches the guard of the route.
 * Both writes run in one transaction; a re-run changes nothing.
 *
 * Usage:
 *   node scripts/seed-bka-gifts-menu.mjs            # dry run (default)
 *   node scripts/seed-bka-gifts-menu.mjs --apply    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TENANT = 'bka';
const NAME = 'gifts';
const AFTER = 'album';
const ROW = {
  name: NAME, label: 'Geschenke', url: '/transfer/all/c-transfers', action: 'navigate',
  roleNeeded: 'resourceAdmin', icon: 'gifts', tenants: [TENANT], menuItems: [], data: [],
  description: '', tags: '', nickName: '', isArchived: false, index: `n:${NAME} a:navigate k:${NAME}`,
};

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const rowRef = db.collection('menuItems').doc(`${NAME}_${TENANT}`);
  const rootRef = db.collection('menuItems').doc(`main_${TENANT}`);

  await db.runTransaction(async (tx) => {
    const [row, root] = await Promise.all([tx.get(rowRef), tx.get(rootRef)]);
    if (!root.exists) throw new Error(`menuItems/main_${TENANT} is missing`);
    const items = root.get('menuItems') ?? [];

    if (row.exists) console.log(`menuItems/${rowRef.id} exists already.`);
    else console.log(`create menuItems/${rowRef.id}:`, JSON.stringify(ROW));

    const at = items.indexOf(AFTER);
    const next = items.includes(NAME) ? items
      : at === -1 ? [...items, NAME] : [...items.slice(0, at + 1), NAME, ...items.slice(at + 1)];
    if (next === items) console.log(`main_${TENANT} lists '${NAME}' already.`);
    else console.log(`main_${TENANT}.menuItems →`, JSON.stringify(next));

    if (!apply) return;
    if (!row.exists) tx.create(rowRef, ROW);
    if (next !== items) tx.update(rootRef, { menuItems: next });
  });
  console.log(apply ? 'Applied.' : 'Dry run: nothing written. Re-run with --apply.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
