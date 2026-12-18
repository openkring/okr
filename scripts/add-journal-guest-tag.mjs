/**
 * ONE-OFF — add the `@tag.reisetagebuch-gast` key (JOURNAL_GUEST_TAG) to every `person` tag definition (spec 1.232 §5.7,
 * travel-journal guests invited by email; the server tags the small person it creates with it).
 *
 * Per the `tag-model` skill there is one non-archived `tags` document per (tagModel, tenant); the
 * `tags` field is a comma-separated string. This appends the key to every `person` definition (shared or a tenant's own copy)
 * that lacks it, EDITING IN PLACE (never a fork: every tenant on a shared definition must get it).
 * The label lives in the app bundle (libs/shared/i18n/src/root/*.json under `tag.reisetagebuch-gast`).
 * The seed template (`tenants: ['default']`) is a seed marker, not a tenant: it is skipped.
 *
 * Dry-run by default; `--write` applies. Prints per definition: doc id, tenants, current list,
 * what would be added. Nothing else from the database is printed.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TAG = '@tag.reisetagebuch-gast'; // = JOURNAL_GUEST_TAG in @okr/shared-constants
const WRITE = process.argv.includes('--write');

if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/add-journal-guest-tag.mjs [--write]\n  default: dry run; --write appends @tag.reisetagebuch-gast to every person tag definition.');
  process.exit(0);
}

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const snap = await db.collection('tags').where('tagModel', '==', 'person').get();
let changes = 0;
for (const d of snap.docs) {
  const data = d.data();
  if (data.isArchived === true) continue;
  // the seed template is not a tenant's definition (tag-model skill)
  if (Array.isArray(data.tenants) && data.tenants.length === 1 && data.tenants[0] === 'default') continue;
  const current = typeof data.tags === 'string' ? data.tags : '';
  const list = current.split(',').map(t => t.trim()).filter(Boolean);
  const tenants = Array.isArray(data.tenants) ? data.tenants.join(',') : String(data.tenants);
  if (list.includes(TAG)) {
    console.log(`${d.id} [tenants: ${tenants}] already has ${TAG}`);
    continue;
  }
  changes++;
  console.log(`${d.id} [tenants: ${tenants}] current: "${current}" -> add ${TAG}`);
  // appended in the document's own style: ', ' when it already separates with a space, else ','
  const separator = current.trim() === '' ? '' : (current.includes(', ') ? ', ' : ',');
  if (WRITE) await d.ref.update({ tags: `${current.replace(/[,\s]+$/, '')}${separator}${TAG}` });
}
console.log(WRITE ? `>>> WRITTEN — ${changes} person tag definition(s) updated.`
                  : `>>> DRY RUN — would update ${changes} person tag definition(s).`);
