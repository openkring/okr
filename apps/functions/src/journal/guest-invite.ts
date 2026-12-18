import { logger } from 'firebase-functions/v2';
import { Firestore } from 'firebase-admin/firestore';

import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';
import {
  AddressCollection, JournalCollection, JournalGuestLink, JournalGuestLinksDoc, JournalPrivateCollection, MembershipCollection,
  PersonCollection, UserCollection,
} from '@okr/shared-models';
import { DateFormat, getDeletePatch, getTodayStr } from '@okr/shared-util-core';

import { findExistingPerson } from '../calendar/invite-guest';
import { guestAddressDoc, guestPersonDoc, normalizeEmail as normalizeTyped, type AddressHit } from '../calendar/invite-guest.logic';
import { OutboxDoc, WorkflowOutboxCollection } from '../workflow/outbox';
import { guestMessage } from './notify.logic';
import { linkedGuestCandidates, mayRelease } from './guest-invite.logic';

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
    if (person && person['isArchived'] !== true && ((person['tenants'] ?? []) as string[]).includes(tenantId)) return key;
  }
  return undefined;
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
  const doc: OutboxDoc = {
    tenants: [args.tenantId], kind: 'sendEmail', ruleKey: `journal:${args.journalKey}`, day: getTodayStr(DateFormat.StoreDate), state: 'pending',
    payload: { to: args.to, subject: message.subject, body: message.html, template: '' },
  };
  await db.collection(WorkflowOutboxCollection).add(doc);
}

/**
 * Archives a person this feature created, when nothing else uses it any more (`mayRelease`): the person and its
 * addresses are archived (`getDeletePatch`). Anything else: does nothing. Returns whether it archived.
 */
export async function releaseGuestPerson(db: Firestore, journalKey: string, personKey: string, tenantId: string): Promise<boolean> {
  const personRef = db.collection(PersonCollection).doc(personKey);
  const person = (await personRef.get()).data();
  const tenants = Array.isArray(person?.['tenants']) ? (person['tenants'] as string[]) : [];
  if (!person || person['isArchived'] === true || !tenants.includes(tenantId)) return false;

  const own = linksIn((await privateRef(db, journalKey, JournalGuestLinksDoc).get()).data()).filter((l) => l.personKey === personKey);
  const [users, memberships, journals] = await Promise.all([
    db.collection(UserCollection).where('personKey', '==', personKey).limit(1).get(),
    db.collection(MembershipCollection).where('memberKey', '==', personKey).get(),
    db.collection(JournalCollection).where('tenants', 'array-contains', tenantId).get(),
  ]);
  let linkInOtherJournal = false;
  for (const j of journals.docs.filter((d) => d.id !== journalKey)) {
    if (linksIn((await privateRef(db, j.id, JournalGuestLinksDoc).get()).data()).some((l) => l.personKey === personKey)) { linkInOtherJournal = true; break; }
  }
  if (!mayRelease({
    tags: person['tags'], hasUser: !users.empty, liveMembership: memberships.docs.some((m) => m.data()['isArchived'] !== true),
    linkHere: own.length === 0 ? 'none' : own.some((l) => !l.revokedAt) ? 'live' : 'revoked', linkInOtherJournal,
  })) return false;

  return archivePersonAndAddresses(db, personKey, tenants, tenantId);
}

/** Archives the person and its addresses for this tenant (`getDeletePatch`); false for a fleet-shared person. */
async function archivePersonAndAddresses(db: Firestore, personKey: string, tenants: string[], tenantId: string): Promise<boolean> {
  const personRef = db.collection(PersonCollection).doc(personKey);
  const addresses = await db.collection(AddressCollection).where('parentKey', '==', `person.${personKey}`).get();
  const batch = db.batch();
  const personPatch = getDeletePatch(tenants, tenantId);
  if (Object.keys(personPatch).length === 0) return false; // fleet-shared: not ours to archive
  batch.update(personRef, personPatch);
  for (const a of addresses.docs) {
    const aTenants = Array.isArray(a.data()['tenants']) ? (a.data()['tenants'] as string[]) : [];
    const patch = getDeletePatch(aTenants, tenantId);
    if (Object.keys(patch).length > 0) batch.update(a.ref, patch);
  }
  await batch.commit();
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
    await archivePersonAndAddresses(db, personKey, [tenantId], tenantId);
  } catch (error) {
    logger.warn(`manageJournalGuest: an unlinked guest person could not be archived: ${(error as Error)?.message ?? 'unknown'}`);
  }
}
