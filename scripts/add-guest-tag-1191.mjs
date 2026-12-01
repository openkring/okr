/**
 * ONE-OFF — add the `@tag.guest` key to every `person` tag definition (plan 1.191, external guests).
 *
 * Per the `tag-model` skill there is one non-archived `tags` document per (tagModel, tenant); the
 * `tags` field is a comma-separated string. This appends `@tag.guest` to every `person` definition
 * that lacks it, EDITING IN PLACE (never a fork: every tenant on a shared definition must get it).
 * The label lives in the app bundle (libs/shared/i18n/src/root/*.json under `tag.guest`).
 *
 * Dry-run by default; `--write` applies. Prints per definition: doc id, tenants, current list,
 * what would be added. Nothing else from the database is printed.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TAG = '@tag.guest';
const WRITE = process.argv.includes('--write');

if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/add-guest-tag-1191.mjs [--write]\n  default: dry run; --write appends @tag.guest to every person tag definition.');
  process.exit(0);
}

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const snap = await db.collection('tags').where('tagModel', '==', 'person').get();
let changes = 0;
for (const d of snap.docs) {
  const data = d.data();
  if (data.isArchived === true) continue;
  const current = typeof data.tags === 'string' ? data.tags : '';
  const list = current.split(',').map(t => t.trim()).filter(Boolean);
  const tenants = Array.isArray(data.tenants) ? data.tenants.join(',') : String(data.tenants);
  if (list.includes(TAG)) {
    console.log(`${d.id} [tenants: ${tenants}] already has ${TAG}`);
    continue;
  }
  changes++;
  console.log(`${d.id} [tenants: ${tenants}] current: "${current}" -> add ${TAG}`);
  if (WRITE) await d.ref.update({ tags: [...list, TAG].join(',') });
}
console.log(WRITE ? `>>> WRITTEN — ${changes} person tag definition(s) updated.`
                  : `>>> DRY RUN — would update ${changes} person tag definition(s).`);
