/**
 * ONE-TIME MIGRATION (spec 1.187) — the legacy flag `app-config/{tenant}.integrations.jitsi`
 * becomes the catalogue block `'video'` in `enabledFeatures`.
 *
 * For every app-config doc with `integrations.jitsi === true`:
 *   1. add 'video' to `enabledFeatures` (idempotent: already present = nothing to add),
 *   2. delete `integrations.jitsi` with FieldValue.delete().
 * A doc without an `enabledFeatures` array is NOT touched (a legacy config runs every block;
 * writing a one-element array would switch the rest off) — it is printed for manual handling.
 *
 * Admin SDK on purpose: the rules keep tenants out of `enabledFeatures`.
 *
 * Usage:
 *   node scripts/migrate-jitsi-flag-to-video-block.mjs           # dry run (default)
 *   node scripts/migrate-jitsi-flag-to-video-block.mjs --write   # apply
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const write = process.argv.includes('--write');

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

async function main() {
  const snap = await db.collection('app-config').get();
  console.log(`${write ? 'WRITE' : 'DRY RUN'} — ${snap.size} app-config docs\n`);

  let flagged = 0;
  let changed = 0;
  let manual = 0;
  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.integrations?.jitsi !== true) continue;
    flagged++;

    const features = data.enabledFeatures;
    if (!Array.isArray(features)) {
      manual++;
      console.log(`${doc.id}: MANUAL — integrations.jitsi is on but enabledFeatures is ${JSON.stringify(features)} (not an array); not touched`);
      continue;
    }

    const hasVideo = features.includes('video');
    console.log(`${doc.id}: ${hasVideo ? "'video' already in enabledFeatures" : "add 'video' to enabledFeatures"}, delete integrations.jitsi`);
    changed++;
    if (!write) continue;

    const patch = { 'integrations.jitsi': FieldValue.delete() };
    if (!hasVideo) patch.enabledFeatures = FieldValue.arrayUnion('video');
    await doc.ref.update(patch);
  }

  console.log(`\n${flagged} with the flag, ${changed} ${write ? 'migrated' : 'to migrate'}, ${manual} for manual handling.`);
  if (!write) console.log('Dry run — nothing written. Re-run with --write to apply.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
