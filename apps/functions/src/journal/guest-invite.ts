import { logger } from 'firebase-functions/v2';
import { DocumentReference, Firestore, QueryDocumentSnapshot, Transaction, WriteBatch } from 'firebase-admin/firestore';

import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';
import {
  AddressCollection, JournalCollection, JournalGuestLink, JournalGuestLinksDoc, JournalPrivateCollection, MembershipCollection,
  PersonCollection, UserCollection,
} from '@okr/shared-models';
import { DateFormat, getDeletePatch, getTodayStr } from '@okr/shared-util-core';

import { findExistingPerson } from '../calendar/invite-guest';
import { guestAddressDoc, guestPersonDoc, normalizeEmail as normalizeTyped, type AddressHit } from '../calendar/invite-guest.logic';
import { OutboxDoc, WorkflowOutboxCollection } from '../workflow/outbox';
import { journalMailFrame, journalMailSender } from './journal-mail';
import { guestMessage } from './notify.logic';
import { isLivePerson, linkedGuestCandidates, mayRelease, shutOutGuests } from './guest-invite.logic';

const privateRef = (db: Firestore, jk: string, doc: string) => db.doc(`${JournalCollection}/${jk}/${JournalPrivateCollection}/${doc}`);
const linksIn = (data: Record<string, unknown> | undefined): JournalGuestLink[] => (Array.isArray(data?.['links']) ? (data['links'] as JournalGuestLink[]) : []);

/** The live person of the tenant that has this email, or undefined. Same lookup as the calendar's guest invite. */
export function findGuestPerson(db: Firestore, email: string, tenantId: string): Promise<string | undefined> {
  return findExistingPerson(db, email, tenantId);
}

/**
 * A live person of the tenant that already holds a link in THIS journal and has this email (both spellings, as the
 * calendar's lookup): a re-invite reuses that guest instead of making a second person, link and mail. Open to every
 * author — they already see these guests; at most it confirms a guessed second address of one of them (daily limit).
 */
export async function findLinkedGuest(db: Firestore, journalKey: string, typedEmail: string, tenantId: string): Promise<string | undefined> {
  const links = linksIn((await privateRef(db, journalKey, JournalGuestLinksDoc).get()).data());
  if (links.length === 0) return undefined;
  const spellings = [...new Set([normalizeTyped(typedEmail), typedEmail.trim()])];
  const snaps = await Promise.all(spellings.map((e) => db.collection(AddressCollection).where('email', '==', e).get()));
  const hits = snaps.flatMap((snap) => snap.docs.map((d) => d.data() as AddressHit));
  for (const key of linkedGuestCandidates(hits, links, tenantId)) {
    const person = key.includes('/') ? undefined : (await db.collection(PersonCollection).doc(key).get()).data();
    if (isLivePerson(person, tenantId)) return key;
  }
  return undefined;
}

/**
 * Whether this email (normalized) belongs to somebody who had a link in this journal and has none that works now. Starts
 * from the links and counts archived rows too: removing a guest archives the person and its address (`releaseGuestPerson`),
 * so `findLinkedGuest` no longer sees them.
 */
export async function isShutOutEmail(db: Firestore, journalKey: string, email: string): Promise<boolean> {
  const links = linksIn((await privateRef(db, journalKey, JournalGuestLinksDoc).get()).data());
  const parents = shutOutGuests(links, new Date().toISOString()).map((key) => `person.${key}`);
  const chunks: string[][] = [];
  for (let i = 0; i < parents.length; i += 30) chunks.push(parents.slice(i, i + 30)); // `in` takes 30 values
  const snaps = await Promise.all(chunks.map((c) => db.collection(AddressCollection).where('parentKey', 'in', c).select('email').get()));
  return snaps.some((snap) => snap.docs.some((d) => {
    const stored: unknown = d.data()['email'];
    return typeof stored === 'string' && stored.trim().toLowerCase() === email;
  }));
}

/**
 * Creates the small person record of an unknown guest and its email in ONE batch (a failure never leaves a tagged
 * person without an address): names, tenant, the journal-guest tag. Returns the person key.
 */
export async function createGuestPerson(db: Firestore, firstName: string, lastName: string, email: string, tenantId: string): Promise<string> {
  const input = { caleventKey: '', firstName, lastName, email };
  const personRef = db.collection(PersonCollection).doc();
  const batch = db.batch();
  batch.create(personRef, { ...guestPersonDoc(input, tenantId), tags: JOURNAL_GUEST_TAG });
  batch.create(db.collection(AddressCollection).doc(), guestAddressDoc(personRef.id, input, tenantId));
  await batch.commit();
  return personRef.id;
}

/** Queues the invitation mail for this one guest (the same outbox as the notices). */
export async function queueInviteMail(
  db: Firestore, args: { journalKey: string; tenantId: string; to: string; link: string; journalTitle: string; authorName: string },
): Promise<void> {
  const title = args.journalTitle || 'Reisetagebuch';
  const text = `${args.authorName || 'Jemand'} hat dich zum Reisetagebuch «${title}» eingeladen. Mit dem persönlichen Link unten liest du mit und kannst kommentieren.`;
  const message = guestMessage({ subject: `Einladung zum Reisetagebuch «${title}»`, text }, args.link, `${args.link}?mute=1`);
  const frame = await journalMailFrame(args.tenantId, args.journalKey);
  const doc: OutboxDoc = {
    tenants: [args.tenantId], kind: 'sendEmail', ruleKey: `journal:${args.journalKey}`, day: getTodayStr(DateFormat.StoreDate), state: 'pending',
    payload: { to: args.to, subject: message.subject, body: frame(message.html), template: '', ...(await journalMailSender(db, args.journalKey)) },
  };
  await db.collection(WorkflowOutboxCollection).add(doc);
}

/**
 * Archives a person this feature created, when nothing else uses it any more (`mayRelease`): the person and its
 * addresses are archived (`getDeletePatch`). Anything else: does nothing. Returns whether it archived.
 * One transaction over the person and the link lists: a re-invite that writes a link meanwhile makes it run again and
 * keep the person; one that comes after it finds the person archived (`isLivePerson`) and makes a new one.
 */
export async function releaseGuestPerson(db: Firestore, journalKey: string, personKey: string, tenantId: string): Promise<boolean> {
  const personRef = db.collection(PersonCollection).doc(personKey);
  return db.runTransaction(async (tx) => {
    const person = (await tx.get(personRef)).data();
    if (!person || !isLivePerson(person, tenantId)) return false;
    const own = linksIn((await tx.get(privateRef(db, journalKey, JournalGuestLinksDoc))).data()).filter((l) => l.personKey === personKey);
    const [users, memberships, journals, addresses] = await Promise.all([
      tx.get(db.collection(UserCollection).where('personKey', '==', personKey).limit(1)),
      tx.get(db.collection(MembershipCollection).where('memberKey', '==', personKey)),
      tx.get(db.collection(JournalCollection).where('tenants', 'array-contains', tenantId)),
      tx.get(addressesOf(db, personKey)),
    ]);
    const others = journals.docs.filter((d) => d.id !== journalKey).map((d) => privateRef(db, d.id, JournalGuestLinksDoc));
    const otherLinks = others.length > 0 ? await tx.getAll(...others) : [];
    if (!mayRelease({
      tags: person['tags'], hasUser: !users.empty, liveMembership: memberships.docs.some((m) => m.data()['isArchived'] !== true),
      linkHere: own.length === 0 ? 'none' : own.some((l) => !l.revokedAt) ? 'live' : 'revoked',
      linkInOtherJournal: otherLinks.some((snap) => linksIn(snap.data()).some((l) => l.personKey === personKey)),
    })) return false;
    return archivePersonAndAddresses(tx, personRef, person['tenants'] as string[], addresses.docs, tenantId);
  });
}

const addressesOf = (db: Firestore, personKey: string) => db.collection(AddressCollection).where('parentKey', '==', `person.${personKey}`);

/** Archives the person and its addresses for this tenant (`getDeletePatch`); false for a fleet-shared person. */
function archivePersonAndAddresses(
  writer: Transaction | WriteBatch, personRef: DocumentReference, tenants: string[], addresses: QueryDocumentSnapshot[], tenantId: string,
): boolean {
  // both writers have the same `update`; the union of their overloads does not resolve
  const update = (ref: DocumentReference, patch: Record<string, unknown>) => void (writer as WriteBatch).update(ref, patch);
  const personPatch = getDeletePatch(tenants, tenantId);
  if (Object.keys(personPatch).length === 0) return false; // fleet-shared: not ours to archive
  update(personRef, personPatch);
  for (const a of addresses) {
    const aTenants = Array.isArray(a.data()['tenants']) ? (a.data()['tenants'] as string[]) : [];
    const patch = getDeletePatch(aTenants, tenantId);
    if (Object.keys(patch).length > 0) update(a.ref, patch);
  }
  return true;
}

/**
 * Best effort: archives a guest person `createGuestPerson` just made when its link could not be written — no link
 * means `release` would never find it. The links are read again first: a commit whose answer got lost did write the
 * link, and that guest must stay (so must one whose links cannot be read). Never throws; logs no PII.
 */
export async function discardGuestPerson(db: Firestore, journalKey: string, personKey: string, tenantId: string): Promise<void> {
  try {
    const links = linksIn((await privateRef(db, journalKey, JournalGuestLinksDoc).get()).data());
    if (links.some((l) => l.personKey === personKey)) return;
    const batch = db.batch();
    const addresses = await addressesOf(db, personKey).get();
    if (archivePersonAndAddresses(batch, db.collection(PersonCollection).doc(personKey), [tenantId], addresses.docs, tenantId)) await batch.commit();
  } catch (error) {
    logger.warn(`manageJournalGuest: an unlinked guest person could not be archived: ${(error as Error)?.message ?? 'unknown'}`);
  }
}
