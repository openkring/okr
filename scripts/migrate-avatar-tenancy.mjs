/**
 * Avatar tenancy migration (planning/specs/2026-12-11-avatar-tenancy-spec.md §7, steps M1–M7).
 *
 * DRY RUN by default: reads `avatars` and `persons`, prints the plan as JSON (counts + ids per step).
 * `--apply` writes it: Firestore in batches of 400, M6 copies Storage objects (never deletes a source).
 * Idempotent — a second run plans nothing. Run after the functions, rules and app release (§8).
 * A failed batch (e.g. an M2/M5 `create` of a bare doc that appeared between planning and apply, or a
 * doc deleted meanwhile) stops the run; re-run it: the planner reads the current state again, plans only
 * what is still missing, and the batches already committed are not repeated.
 *
 * Usage:
 *   node scripts/migrate-avatar-tenancy.mjs            # dry run
 *   node scripts/migrate-avatar-tenancy.mjs --apply    # write
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { planAvatarMigration } from './lib/avatar-tenancy-migration.mjs';

const APPLY = process.argv.includes('--apply');
const BATCH = 400;
const STEPS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6'];

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const db = getFirestore();

const avatarSnap = await db.collection('avatars').get();
const avatars = avatarSnap.docs.map((d) => {
  const { okey: _okey, ...data } = d.data();
  return { ...data, id: d.id };
});
const personSnap = await db.collection('persons').select('tenants').get();
const persons = new Map(personSnap.docs.map((d) => [d.id, Array.isArray(d.get('tenants')) ? d.get('tenants') : []]));

const { steps, report } = planAvatarMigration({ avatars, persons });

const summary = {
  mode: APPLY ? 'apply' : 'dry-run',
  avatars: avatars.length,
  persons: persons.size,
  counts: Object.fromEntries(Object.entries(steps).map(([k, ops]) => [k, ops.length])),
  docsPerStep: Object.fromEntries(STEPS.map((k) => [k, steps[k].filter((o) => o.kind !== 'delete').length])),
  report: Object.fromEntries(Object.entries(report).map(([k, v]) => [k, { count: v.length, ids: v }])),
  steps: Object.fromEntries(Object.entries(steps).map(([k, ops]) => [
    k,
    ops.map((o) => (typeof o === 'string' ? o : o.kind === 'delete' ? `delete ${o.id}` : o.kind === 'create' ? `create ${o.id} <- ${o.from}` : o.kind === 'copyObject' ? `copy ${o.id}: ${o.from} -> ${o.to}` : `set ${o.id} ${JSON.stringify(o.data)}`)),
  ])),
};

if (APPLY) {
  const col = db.collection('avatars');
  const bucket = getStorage().bucket();
  const applied = {};
  for (const step of STEPS) {
    const ops = steps[step];
    if (step === 'M6') {
      for (const op of ops) {
        const [exists] = await bucket.file(op.from).exists();
        if (!exists) { console.error(`M6: source missing, skipped ${op.id}: ${op.from}`); continue; }
        await bucket.file(op.from).copy(bucket.file(op.to)); // the source stays
        await col.doc(op.id).update({ storagePath: op.to });
      }
    } else {
      // M2/M5 hold create+delete pairs; an even batch size keeps each pair in one atomic batch
      for (let i = 0; i < ops.length; i += BATCH) {
        const batch = db.batch();
        for (const op of ops.slice(i, i + BATCH)) {
          if (op.kind === 'set') batch.update(col.doc(op.id), op.data);
          else if (op.kind === 'create') batch.create(col.doc(op.id), op.data);
          else if (op.kind === 'delete') batch.delete(col.doc(op.id));
        }
        await batch.commit();
      }
    }
    applied[step] = ops.length;
  }
  summary.applied = applied;
}

console.log(JSON.stringify(summary, null, 2));
