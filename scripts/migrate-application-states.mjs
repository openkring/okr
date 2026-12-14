/**
 * ONE-TIME MIGRATION (2026-12-14) — applications (Anmeldungen) move to the seven states
 * open · waitlist · invited · inCourse · admitted · closed.aborted · closed.declined.
 *
 * Legacy value       → new value
 *   applied, reviewing → open, refined by the course answer: courseState invited → invited,
 *                        accepted → inCourse, declined → waitlist
 *   closed.approved    → admitted
 *   closed.denied      → closed.aborted   (the club refused)
 *   closed.cancelled   → closed.declined  (the applicant withdrew)
 *
 * The mapping is a copy of `normalizeApplicationState` (libs/shared/util-core/src/lib/application-state.util.ts)
 * — keep the two in step. The app and the functions read legacy values correctly without this script
 * (they normalise on read); it only makes the stored data, the `index` and Firestore queries consistent.
 * `courseState` is left as it is (the applicant's own course answer). Archived documents are migrated too.
 *
 * Usage:
 *   node scripts/migrate-application-states.mjs           # dry run (default): prints what would change
 *   node scripts/migrate-application-states.mjs --apply   # write
 * Requires: gcloud auth application-default login. Deploy the functions and release the app FIRST.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const LEGACY = {
  'applied':          'open',
  'reviewing':        'open',
  'closed.approved':  'admitted',
  'closed.denied':    'closed.aborted',
  'closed.cancelled': 'closed.declined',
};
const STATES = ['open', 'waitlist', 'invited', 'inCourse', 'admitted', 'closed.aborted', 'closed.declined'];

function newState(state, courseState) {
  const raw = state ?? '';
  if (STATES.includes(raw)) return raw;
  const mapped = LEGACY[raw] ?? 'open';
  if (mapped !== 'open') return mapped;
  switch (courseState ?? '') {
    case 'invited':  return 'invited';
    case 'accepted': return 'inCourse';
    case 'declined': return 'waitlist';
    default:         return 'open';
  }
}

/** the `s:` element of the search index (getApplicationIndex) carries the state */
function newIndex(index, oldState, state) {
  if (!index) return index;
  const escaped = String(oldState ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\s)s:${escaped}(?=\\s|$)`);
  return re.test(index) ? index.replace(re, `$1s:${state}`) : `${index} s:${state}`.trim();
}

const apply = process.argv.includes('--apply');

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const snap = await db.collection('applications').get();
  const counts = {};
  let batch = db.batch();
  let pending = 0;
  let changed = 0;

  for (const doc of snap.docs) {
    const data = doc.data();
    const state = newState(data.state, data.courseState);
    if (state === data.state) continue;
    const key = `${data.state ?? '(none)'}${data.courseState ? `/${data.courseState}` : ''} → ${state}`;
    counts[key] = (counts[key] ?? 0) + 1;
    changed++;
    if (!apply) continue;
    batch.update(doc.ref, { state, index: newIndex(data.index, data.state, state) });
    if (++pending === 400) { await batch.commit(); batch = db.batch(); pending = 0; }
  }
  if (apply && pending > 0) await batch.commit();

  console.log(`applications: ${snap.size} read, ${changed} ${apply ? 'migrated' : 'to migrate (dry run)'}`);
  for (const [k, n] of Object.entries(counts).sort()) console.log(`  ${k}: ${n}`);
  if (!apply && changed > 0) console.log('Run again with --apply to write.');
}

main().catch((err) => { console.error(err); process.exit(1); });
