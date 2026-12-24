/**
 * ONE-TIME (spec 3.67): adds the paragraph «Spracheingabe» to chapter 12 of the Datenschutzerklärung,
 * `sections/privacy12dataProcessing`. The section is shared: the text appears at once in every tenant app.
 * A tenant's own copy (`privacy12dataProcessing_<tenant>`) is extended too. Already there → skipped.
 *
 * Usage:
 *   node scripts/add-privacy-voice-input-367.mjs            # dry run (default)
 *   node scripts/add-privacy-voice-input-367.mjs --apply    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { SECTION_ID, VOICE_PARAGRAPH, parseArgs, planSection } from './add-privacy-voice-input-367.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply } = cli;

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const copies = await db.collection('sections').where('name', '==', SECTION_ID).get();
const ids = [...new Set([SECTION_ID, ...copies.docs.map((d) => d.id)])];

for (const id of ids) {
  const ref = db.collection('sections').doc(id);
  const plan = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const p = planSection(snap.data());
    if (apply && p.action === 'update') tx.update(ref, { 'properties.blocks': p.blocks });
    return { ...p, tenants: snap.data()?.tenants ?? [] };
  });
  console.log(`[${plan.action.toUpperCase()}] sections/${id} — ${plan.reason} (${plan.tenants.join(', ')})`);
}
console.log(`\n${VOICE_PARAGRAPH}\n`);
if (apply) console.log('Done. Re-run without --apply: every line must read SKIP.');
