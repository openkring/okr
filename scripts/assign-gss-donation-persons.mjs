/**
 * One-off: assigns the person to every posted GSS donation («GS Spende <first name> <last name>») that has none, so the
 * donor's receipt in the app includes it. Only the counterparty changes; an assigned booking is never touched.
 *   node scripts/assign-gss-donation-persons.mjs            # dry run
 *   node scripts/assign-gss-donation-persons.mjs --apply    # write
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const BOOKS = 'gss';
const TENANT = 'scs';
const PREFIX = 'GS Spende ';
const apply = process.argv.includes('--apply');

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const [bookings, persons, periods] = await Promise.all([
  db.collection('bookings').where('accountingTenantId', '==', BOOKS).get(),
  db.collection('persons').where('tenants', 'array-contains', TENANT).get(),
  db.collection('periods').where('accountingTenantId', '==', BOOKS).get(),
]);
const locked = new Set(periods.docs.filter((d) => d.data().isLocked).map((d) => String(d.data().year)));

const changes = [];
for (const doc of bookings.docs) {
  const b = doc.data();
  if (b.isArchived || b.status !== 'posted' || b.counterparty?.key || !b.title?.startsWith(PREFIX)) continue;
  const name = b.title.slice(PREFIX.length).trim();
  const matches = persons.docs.filter((p) => !p.data().isArchived && `${p.data().firstName} ${p.data().lastName}` === name);
  const label = `No. ${b.bookingNo}  ${b.date}  ${name}`;
  if (matches.length !== 1 || locked.has(b.date.slice(0, 4))) {
    console.log(`SKIP    ${label}: ${matches.length !== 1 ? `${matches.length} persons with this name` : 'the year is locked'}`);
    continue;
  }
  const p = matches[0].data();
  changes.push({ doc, counterparty: { key: matches[0].id, modelType: 'person', name1: p.firstName, name2: p.lastName, type: p.gender ?? '', subType: '', label: '' } });
  console.log(`ASSIGN  ${label} -> person ${matches[0].id}`);
}
if (apply && changes.length) {
  const batch = db.batch();
  // fails as a whole when one of the bookings changed since it was read
  for (const { doc, counterparty } of changes) batch.update(doc.ref, { counterparty }, { lastUpdateTime: doc.updateTime });
  await batch.commit();
}
console.log(apply ? `${changes.length} written.` : `Dry run, nothing written: ${changes.length} to assign. Pass --apply to write.`);
