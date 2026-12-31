/**
 * One-off: lists the GSS receipts 2026, sent as single mail jobs, as one entry in «Versände», with their delivery status.
 *   node scripts/add-gss-receipts-to-mailings.mjs            # dry run
 *   node scripts/add-gss-receipts-to-mailings.mjs --apply    # write
 *
 * `onMailing` SENDS every new `mailings` document to its `deliveries`. So the document is created without recipients
 * (the trigger works on that snapshot, sends nothing and sets it to «sent»), and they are added by an update, which triggers nothing.
 * The status comes from the `emailEvents` of the category `mailing.<key>`; the mails left without one, so it is added to their events.
 */
import { pathToFileURL } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

const TENANT = 'scs';
const KEY = 'gss-goennerbestaetigung-2026';
const EXPECTED = 15;
const SENDER_UID = 'owner_scs';
const CATEGORY = `mailing.${KEY}`;
/** A mail's first event comes at most this long after its job was created. */
const FIRST_EVENT_MS = 15 * 60 * 1000;

const address = (s) => String(s ?? '').trim().toLowerCase();

/** StoreDateTime (yyyymmddhhmmss) in Swiss time. */
export function storeDateTime(date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', dateStyle: 'short', timeStyle: 'medium' }).format(date).replace(/\D/g, '');
}

/** The one mail among an address's events that was delivered right after `sentMs`; events of another Versand never count. */
export function eventsOfMail(events, sentMs) {
  const byMessage = Map.groupBy(events.filter((e) => !e.category || e.category === CATEGORY), (e) => e.message_id);
  const hits = [...byMessage.values()].filter((list) => {
    const first = Math.min(...list.map((e) => Number(e.timestamp) * 1000));
    return list.some((e) => e.event === 'delivery') && first >= sentMs - 1000 && first <= sentMs + FIRST_EVENT_MS;
  });
  return hits.length === 1 ? hits[0] : undefined;
}

async function build(db) {
  const jobs = (await db.collection('mailJobs').orderBy(FieldPath.documentId()).startAt(`${KEY}-`).endBefore(`${KEY}.`).get()).docs
    .filter((d) => !d.id.startsWith(`${KEY}-test-`));
  if (jobs.length !== EXPECTED || jobs.some((d) => d.data().state !== 'sent')) throw new Error(`expected ${EXPECTED} sent mail jobs, found ${jobs.length}`);
  const donors = new Set((await db.collection('bookings').where('accountingTenantId', '==', 'gss').get()).docs.map((d) => d.data())
    .filter((b) => b.status === 'posted' && String(b.date).startsWith('2026')).map((b) => b.counterparty?.key).filter(Boolean));
  const rows = [];
  for (const job of jobs) {
    const to = address(job.data().to[0]);
    const directory = (await db.collection('address-directory').where('favEmail', '==', job.data().to[0]).get()).docs
      .filter((d) => d.id.startsWith(`${TENANT}_person.`)).map((d) => d.id.slice(`${TENANT}_person.`.length));
    // a mail that went to an address other than the person's favourite one
    const others = directory.length > 0 ? [] : (await db.collection('addresses').where('email', '==', job.data().to[0]).get()).docs.map((d) => d.data())
      .filter((a) => a.tenants?.includes(TENANT) && !a.isArchived && String(a.parentKey).startsWith('person.')).map((a) => a.parentKey.slice('person.'.length));
    const candidates = [...new Set([...directory, ...others])];
    const persons = candidates.length > 1 ? candidates.filter((key) => donors.has(key)) : candidates;
    if (persons.length !== 1) throw new Error(`${job.id}: ${persons.length} persons for its address`);
    const found = (await db.collection('emailEvents').where('email', '==', to).get()).docs.map((d) => ({ ref: d.ref, ...d.data() }));
    const events = eventsOfMail(found, job.createTime.toMillis());
    if (!events) throw new Error(`${job.id}: its delivery report is missing or not unique`);
    const person = (await db.doc(`persons/${persons[0]}`).get()).data();
    rows.push({ job, to: job.data().to[0], favourite: directory.length > 0, personKey: persons[0], name: `${person?.firstName} ${person?.lastName}`, events });
  }
  if (new Set(rows.map((r) => r.personKey)).size !== EXPECTED) throw new Error('two mails belong to the same person');
  const example = (await db.collection('mailings').where('senderUid', '==', SENDER_UID).get()).docs.map((d) => d.data()).find((m) => m.tenants?.[0] === TENANT);
  if (!example) throw new Error(`no Versand of ${SENDER_UID} to take the sender from`);
  const own = rows.find((r) => r.personKey === example.senderKey);
  if (!own) throw new Error('the sender is not among the recipients');
  const first = own.job.data();
  const stub = {
    tenants: [TENANT], senderUid: SENDER_UID, senderKey: example.senderKey, senderName: example.senderName,
    subject: first.subject, body: '', layout: 'email-layout-gss-goennerbestaetigung_scs', from: first.from,
    to: [], cc: [], attachmentName: '', attachments: [], deliveries: [],
    createdAt: storeDateTime(new Date(Math.min(...jobs.map((d) => d.createTime.toMillis())))), state: 'pending',
  };
  const { filename, contentType } = first.attachments[0];
  // no path of a PDF here: each one is personal
  const update = {
    deliveries: rows.map((r) => ({ personKey: r.personKey, channels: ['email'] })), emails: EXPECTED,
    attachmentName: filename, attachments: [{ filename, storagePath: '', contentType }],
    // the status is matched by favourite address; any other address gets its own status line through `to`
    to: rows.filter((r) => !r.favourite).map((r) => r.to),
    // readable by those who see the Versand, so it names the sender's own mail
    mailJobKey: own.job.id,
  };
  return { rows, stub, update };
}

async function main() {
  const apply = process.argv.includes('--apply');
  initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const ref = db.doc(`mailings/${KEY}`);
  const { rows, stub, update } = await build(db);
  const existing = (await ref.get()).data();
  for (const r of rows) console.log(`${r.name.padEnd(22)} ${r.events.map((e) => e.event).sort().join(', ')}`);
  console.log(`\n${existing ? 'COMPLETE' : 'CREATE'}  mailings/${KEY} «${stub.subject}» ${stub.createdAt}, ${update.deliveries.length} recipients, from ${stub.from}`);
  if (!apply) return console.log('Dry run, nothing written. Pass --apply to write.');

  if (!existing) await ref.create(stub);
  let doc = (await ref.get()).data();
  for (let i = 0; doc.state === 'pending' && i < 90; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    doc = (await ref.get()).data();
  }
  if (doc.state !== 'sent') throw new Error(`the trigger left the entry at «${doc.state}»; recipients not added, run again`);
  const batch = db.batch();
  for (const e of rows.flatMap((r) => r.events)) batch.update(e.ref, { category: CATEGORY });
  batch.update(ref, update);
  await batch.commit();
  console.log('Written. No mail was sent.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
