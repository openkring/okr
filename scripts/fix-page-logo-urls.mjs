/**
 * Repoints `pages.logoUrl` from a logo file that no longer exists in the bucket to the tenant's generated
 * `tenant/<id>/logo/logo-round.png` (`pnpm logo:gen`, see the `logo` skill). The hand-made `logo_round.svg`
 * files were retired in 2026-09, but some welcome pages still named them; imgix kept serving a few from its
 * cache, so the bucket decides here, not the CDN.
 *
 * DRY RUN by default; `--apply` writes. Idempotent. Pages of several tenants are only reported.
 *
 * Usage:
 *   node scripts/fix-page-logo-urls.mjs            # dry run
 *   node scripts/fix-page-logo-urls.mjs --apply    # write
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

const APPLY = process.argv.includes('--apply');
initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const bucket = getStorage().bucket();
const exists = async (path) => (await bucket.file(path).exists())[0];

const snap = await getFirestore().collection('pages').where('logoUrl', '>', '').get();
let count = 0;
for (const doc of snap.docs) {
  const { logoUrl, tenants = [] } = doc.data();
  if (!logoUrl.startsWith('tenant/') || (await exists(logoUrl))) continue;
  const target = `tenant/${tenants[0]}/logo/logo-round.png`;
  if (tenants.length !== 1 || !(await exists(target))) {
    console.log(`SKIP  ${doc.id}: ${logoUrl} is missing, but there is no single replacement (${tenants.join(', ')})`);
    continue;
  }
  console.log(`${APPLY ? 'WRITE' : 'PLAN '} ${doc.id}: ${logoUrl} -> ${target}`);
  if (APPLY) await doc.ref.update({ logoUrl: target });
  count++;
}
console.log(`${count} page(s) ${APPLY ? 'updated' : 'to update (dry run, use --apply to write)'}`);
