/**
 * ONE-TIME SEED (spec 1.239 Task 10, `vector` section): the `section_type` category gets the item
 * `vector`, so the section picker offers the drawing section (hidden while the `vectordraw` block is off). Items already present are skipped;
 * archived docs are reported only. A go-live step: run it only after ALL tenant apps run 1.239 —
 * an older client would offer `vector` in its picker but cannot render or configure it.
 *
 * Usage:
 *   node scripts/seed-vector-section-1239.mjs            # dry run (default)
 *   node scripts/seed-vector-section-1239.mjs --apply    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { SECTION_TYPE_CATEGORY, parseArgs, planCategory } from './seed-vector-section-1239.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply } = cli;

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const line = (p) => console.log(`[${p.action.toUpperCase()}] categories/${p.id} — ${p.reason}`);
const docs = (await db.collection('categories').where('name', '==', SECTION_TYPE_CATEGORY).get()).docs.map((s) => ({ ...s.data(), id: s.id }));
const plans = docs.map(planCategory);
plans.forEach(line);
if (docs.length === 0) console.log('WARN no category named section_type found');
if (!apply) process.exit(0);

for (const p of plans.filter((x) => x.action === 'update')) {
  const ref = db.collection('categories').doc(p.id);
  const re = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { id: p.id, action: 'warn', reason: 'gone' };
    const plan = planCategory({ ...snap.data(), id: snap.id });
    if (plan.action === 'update') tx.update(ref, { items: plan.items });
    return plan;
  });
  if (re.action === 'update') console.log(`wrote categories/${p.id}`);
  else line(re);
}
console.log('\nDone. Re-run without --apply: every line must read SKIP.');
