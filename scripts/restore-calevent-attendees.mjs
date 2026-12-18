/**
 * RESTORE A CALEVENT'S ATTENDEES after a stale-array overwrite, from Firestore point-in-time recovery.
 *
 * A client that writes `attendees` from an old in-memory copy replaces the whole array, so every answer
 * given since that copy was loaded disappears. PITR keeps 7 days of versions (minute snapshots beyond the
 * last hour). This takes the list as it stood just before the bad write (`--before`), then re-applies every
 * answer given since the bad write (an entry that differs between the snapshot at `--after` and now).
 *
 * Usage:
 *   node scripts/restore-calevent-attendees.mjs <caleventKey> --before=<ISO> --after=<ISO>          # dry run
 *   node scripts/restore-calevent-attendees.mjs <caleventKey> --before=<ISO> --after=<ISO> --write
 * Requires: gcloud auth application-default login.
 *
 * Case 2026-12-17 «Information Bootshausprojekt» (7i17hej4qe53ixlzcm2j), bad write at 16:42:43Z:
 *   --before=2026-12-17T16:42:00Z --after=2026-12-17T16:43:00Z
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const [key, ...flags] = process.argv.slice(2);
const opt = Object.fromEntries(flags.map(f => f.replace(/^--/, '').split('=')));
if (!key || !opt.before || !opt.after) {
  console.error('usage: restore-calevent-attendees.mjs <caleventKey> --before=<ISO> --after=<ISO> [--write]');
  process.exit(2);
}

if (!getApps().length) initializeApp();
const db = getFirestore();
const ref = db.collection('calevents').doc(key);
const readAt = async iso =>
  (await db.runTransaction(tx => tx.get(ref), { readOnly: true, readTime: Timestamp.fromDate(new Date(iso)) })).data()?.attendees ?? [];

const before = await readAt(opt.before);
const after = await readAt(opt.after);
const afterState = new Map(after.map(a => [a.person.key, a.state]));   // by state: map key order differs between reads

const summary = list => list.reduce((c, a) => ({ ...c, [a.state]: (c[a.state] ?? 0) + 1 }), {});

await db.runTransaction(async tx => {
  const current = (await tx.get(ref)).data()?.attendees ?? [];
  // answers given since the bad write: entries that differ from the overwritten list
  const since = current.filter(a => afterState.get(a.person.key) !== a.state);
  // the bad write's own answer: a person it added who was not on the list before it (the rest of its
  // differences come from the stale copy and are dropped)
  const beforeKeys = new Set(before.map(a => a.person.key));
  const writer = after.filter(a => !beforeKeys.has(a.person.key));
  console.log('answer of the bad write itself:', writer.map(a => `${a.person.name1} ${a.person.name2}: ${a.state}`));
  const restored = [...before];
  for (const entry of [...writer, ...since]) {
    const i = restored.findIndex(a => a.person.key === entry.person.key);
    if (i >= 0) restored[i] = entry; else restored.push(entry);
  }
  console.log('before the bad write:', before.length, summary(before));
  console.log('answers since:', since.map(a => `${a.person.name1} ${a.person.name2}: ${a.state}`));
  console.log('now:', current.length, summary(current));
  console.log('restored:', restored.length, summary(restored));
  if (!flags.includes('--write')) { console.log('dry run — pass --write to apply'); return; }
  tx.update(ref, { attendees: restored });
  console.log('written');
});
