/**
 * FILL `notifications` FROM THE OLD DELIVERY FIELDS on users and app-config (spec 1.241 §6) — dry run by
 * default, idempotent.
 *
 * ═══════════════════════════════════════════════════════════════════════════════════════
 * WHY
 * ═══════════════════════════════════════════════════════════════════════════════════════
 * A member chooses per source how to be notified. Until a doc has the map, the reader derives it from
 * `newsDelivery` / `invoiceDelivery`. This script stores exactly what the reader returns, so nothing
 * changes for anybody. Only missing sources are written; the old fields are never written.
 *
 * ═══════════════════════════════════════════════════════════════════════════════════════
 * ORDER
 * ═══════════════════════════════════════════════════════════════════════════════════════
 *   1. Deploy the Cloud Functions (reader with fallback, bridge).
 *   2. node scripts/migrate-notification-settings.mjs            # dry run
 *      node scripts/migrate-notification-settings.mjs --apply
 *   3. Release the apps.
 *
 * ═══════════════════════════════════════════════════════════════════════════════════════
 * SAFETY
 * ═══════════════════════════════════════════════════════════════════════════════════════
 *   Dry run is the DEFAULT. --apply must be explicit.
 *   Every write requires the doc to be unchanged since it was read, else it is planned again.
 *   --apply first appends each doc's old values to tmp/notification-settings-backup-<time>.jsonl
 *   (git-ignored). A doc planned again has two lines: the LAST one is what the write started from.
 *   A doc that fails is named at the end and does not stop the others; the exit code is then 1. The
 *   summary also comes when a collection cannot be read. Errors are shown by code, never by message.
 *   The output holds no names and no addresses.
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

import { errorKey, migrateDoc, planNotifications, updateArgs } from './migrate-notification-settings.logic.mjs';

const COLLECTIONS = ['users', 'app-config'];
const APPLY = process.argv.includes('--apply');
const BACKUP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tmp');

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const count = (counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1);

/** An app-config doc is named after its tenant. */
const tenantOf = (collection, okey, data) => (collection === 'app-config' ? okey : [data.tenants ?? []].flat().join('+') || '(none)');

/** The planned sources grouped by value, e.g. `email,chat: invoice news | chat: task`. */
function describe(plan) {
  const groups = new Map();
  for (const [source, channels] of Object.entries(plan)) {
    const value = channels.join(',') || 'off';
    groups.set(value, [...(groups.get(value) ?? []), source]);
  }
  return [...groups].map(([value, sources]) => `${value}: ${sources.join(' ')}`).join(' | ');
}

async function main() {
  console.log(`\nFill notifications on ${COLLECTIONS.join(', ')}${APPLY ? '' : '  (DRY RUN — nothing is written)'}\n`);

  const backupFile = join(BACKUP_DIR, `notification-settings-backup-${new Date().toISOString().replaceAll(':', '-')}.jsonl`);
  if (APPLY) {
    mkdirSync(BACKUP_DIR, { recursive: true });
    console.log(`  old values: ${backupFile}\n`);
  }
  const summaries = [];
  const failed = [];
  const errors = new Map();

  try {
    for (const collection of COLLECTIONS) {
      const docs = await db.collection(collection).get();
      const tenants = new Map();
      const results = new Map();
      summaries.push({ collection, size: docs.size, tenants, results });

      for (const doc of docs.docs) {
        try {
          let written;
          if (APPLY) {
            written = await migrateDoc(doc, {
              backup: ({ newsDelivery = null, invoiceDelivery = null, notifications = null }) =>
                appendFileSync(backupFile, `${JSON.stringify({ collection, okey: doc.id, newsDelivery, invoiceDelivery, notifications })}\n`),
              write: (ref, plan, lastUpdateTime) => ref.update(...updateArgs(plan, lastUpdateTime, (source) => new FieldPath('notifications', source))),
            });
          } else {
            const plan = planNotifications(doc.data());
            written = plan && { plan, data: doc.data() };
          }
          if (!written) continue;
          count(tenants, tenantOf(collection, doc.id, written.data));
          count(results, describe(written.plan));
        } catch (err) {
          failed.push(`${collection}/${doc.id}`);
          count(errors, errorKey(err));
        }
      }
    }
  } finally {
    // also when reading a collection fails: what was written before must still be reported
    printReport(summaries, failed, errors);
  }

  console.log(APPLY ? '\nDone.\n' : '\nDry run. Nothing was written. Use --apply to write.\n');
}

function printReport(summaries, failed, errors) {
  for (const { collection, size, tenants, results } of summaries) {
    const total = [...results.values()].reduce((sum, n) => sum + n, 0);
    console.log(`  ${collection}: ${size} documents, ${total} ${APPLY ? 'written' : 'to write'}`);
    for (const [tenant, n] of [...tenants].sort()) console.log(`    ${String(n).padStart(5)}  ${tenant}`);
    for (const [result, n] of [...results].sort((a, b) => b[1] - a[1])) console.log(`    ${String(n).padStart(5)}  ${result}`);
    console.log('');
  }
  if (failed.length === 0) return;
  console.log(`  FAILED (${failed.length}), run again:`);
  for (const [error, n] of errors) console.log(`    ${String(n).padStart(5)}  ${error}`);
  failed.forEach((key) => console.log(`    ${key}`));
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(`\nStopped before the end (${errorKey(err)}). Run it again.\n`);
  process.exitCode = 1;
});
