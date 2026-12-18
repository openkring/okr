import { HttpsError } from 'firebase-functions/v2/https';
import { Firestore } from 'firebase-admin/firestore';

import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';
import {
  AddressCollection, JournalCollection, JournalGuestLink, JournalGuestLinksDoc, JournalNotifyDoc, JournalPrivateCollection, MembershipCollection,
  PersonCollection, UserCollection,
} from '@okr/shared-models';
import { DateFormat, getDeletePatch, getTodayStr } from '@okr/shared-util-core';

import { findExistingPerson } from '../calendar/invite-guest';
import { guestPersonDoc } from '../calendar/invite-guest.logic';
import { OutboxDoc, WorkflowOutboxCollection } from '../workflow/outbox';
import { guestMessage } from './notify.logic';
import { inviteAllowed, nextInviteLog } from './guest-invite.logic';

const privateRef = (db: Firestore, jk: string, doc: string) => db.doc(`${JournalCollection}/${jk}/${JournalPrivateCollection}/${doc}`);

/**
 * Counts one invitation of `authorKey` today on the journal's private notify doc (`invites.<personKey>`), in a
 * transaction so two taps cannot both pass the limit. Throws `resource-exhausted` when today's limit is spent.
 */
export async function consumeInvite(db: Firestore, journalKey: string, authorKey: string): Promise<void> {
  const ref = privateRef(db, journalKey, JournalNotifyDoc);
  const today = getTodayStr(DateFormat.StoreDate);
  await db.runTransaction(async (tx) => {
    const invites = (await tx.get(ref)).data()?.['invites'] as Record<string, { day: string; count: number }> | undefined;
    const log = invites?.[authorKey];
    if (!inviteAllowed(log, today)) throw new HttpsError('resource-exhausted', 'invite-limit');
    tx.set(ref, { invites: { [authorKey]: nextInviteLog(log, today) } }, { merge: true });
  });
}

/** The live person of the tenant that has this email, or undefined. Same lookup as the calendar's guest invite. */
export function findGuestPerson(db: Firestore, email: string, tenantId: string): Promise<string | undefined> {
  return findExistingPerson(db, email, tenantId);
}

/** Creates the small person record of an unknown guest: names, tenant, the journal-guest tag. Returns its key. */
export async function createGuestPerson(db: Firestore, firstName: string, lastName: string, tenantId: string): Promise<string> {
  const ref = db.collection(PersonCollection).doc();
  // the email is stored by the caller (storeEmailIfMissing); the calendar's record carries the privacy flags
  await ref.create({ ...guestPersonDoc({ caleventKey: '', firstName, lastName, email: '' }, tenantId), tags: JOURNAL_GUEST_TAG });
  return ref.id;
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

const linksIn = (data: Record<string, unknown> | undefined): JournalGuestLink[] => (Array.isArray(data?.['links']) ? (data['links'] as JournalGuestLink[]) : []);

/**
 * Archives a person this feature created, when nothing else uses it any more: tagged `JOURNAL_GUEST_TAG`, no live
 * link in this journal, no user, no membership and no guest link of another journal naming it. Then the person and
 * its addresses are archived (`getDeletePatch`). Anything else: does nothing. Returns whether it archived.
 */
export async function releaseGuestPerson(db: Firestore, journalKey: string, personKey: string, tenantId: string): Promise<boolean> {
  const personRef = db.collection(PersonCollection).doc(personKey);
  const person = (await personRef.get()).data();
  const tenants = Array.isArray(person?.['tenants']) ? (person['tenants'] as string[]) : [];
  if (!person || person['isArchived'] === true || !tenants.includes(tenantId)) return false;
  const tags = typeof person['tags'] === 'string' ? (person['tags'] as string).split(',').map((t) => t.trim()) : [];
  if (!tags.includes(JOURNAL_GUEST_TAG)) return false;

  const own = linksIn((await privateRef(db, journalKey, JournalGuestLinksDoc).get()).data());
  if (own.some((l) => l.personKey === personKey && !l.revokedAt)) return false;

  const [users, memberships, journals] = await Promise.all([
    db.collection(UserCollection).where('personKey', '==', personKey).limit(1).get(),
    db.collection(MembershipCollection).where('memberKey', '==', personKey).get(),
    db.collection(JournalCollection).where('tenants', 'array-contains', tenantId).get(),
  ]);
  if (!users.empty || memberships.docs.some((m) => m.data()['isArchived'] !== true)) return false;
  for (const j of journals.docs.filter((d) => d.id !== journalKey)) {
    if (linksIn((await privateRef(db, j.id, JournalGuestLinksDoc).get()).data()).some((l) => l.personKey === personKey)) return false;
  }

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
