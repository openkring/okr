/**
 * ONE-TIME DATA FIX — the transfer list of bka is headed «Geschenke» instead of «Transfers».
 *
 * Creates one tenant override row (`i18nTenantOverride`, editable at /i18n/overrides) for the key
 * `@relationship/transfer/feature.transfers`. The row shows once the app contains the I18nOverrideService that
 * keeps rows on top of a bundle loading after them; an older app ignores it, so the order does not matter.
 * A re-run changes nothing.
 *
 * Usage:
 *   node scripts/seed-bka-gifts-heading.mjs            # dry run (default)
 *   node scripts/seed-bka-gifts-heading.mjs --apply    # perform the write
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TENANT = 'bka';
const ROW = {
  tenantId: TENANT, tenants: [TENANT], module: 'relationship/transfer/feature', key: 'transfers',
  de: 'Geschenke', en: 'Gifts', fr: 'Cadeaux', es: 'Regalos', it: 'Regali',
  isHtml: false, isArchived: false,
};
const DOC_ID = `${TENANT}_relationship-transfer-feature_${ROW.key}`;

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const ref = getFirestore().collection('i18nTenantOverride').doc(DOC_ID);
  if ((await ref.get()).exists) {
    console.log(`i18nTenantOverride/${DOC_ID} exists already: nothing to do.`);
    return;
  }
  console.log(`create i18nTenantOverride/${DOC_ID}:`, JSON.stringify(ROW));
  if (apply) await ref.create(ROW);
  console.log(apply ? 'Applied.' : 'Dry run: nothing written. Re-run with --apply.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
