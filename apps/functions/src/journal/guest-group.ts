import { randomBytes } from 'node:crypto';
import { DocumentData, Firestore, Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

import { AddressCollection, JournalCollection, JournalGuestLink, JournalGuestLinksDoc, JournalPrivateCollection, MembershipCollection, MembershipModel, PersonCollection } from '@okr/shared-models';
import { DateFormat, getTodayStr, isJournalGuestPerson } from '@okr/shared-util-core';
import { groupMemberKeys, GroupGuestCandidate, splitGroupGuests } from '@okr/travel-journal-util';

import { createFirestoreDeps } from '../workflow/firestore-deps';
import { applyInvite, newLinkCode, peopleKeys } from './guest.logic';
import { isLivePerson } from './guest-invite.logic';
import { JournalCaller } from './journal-auth';

/** Keeps the links document and the guest list of one journal far below Firestore's 1 MiB. */
export const GROUP_MEMBERS_MAX = 1000;
const CHUNK = 50;

/** A member of the group who has a link now; the app writes their guest record. Never the email. */
export interface AddedGroupGuest { personKey: string; firstName: string; lastName: string; gender: string }
export interface GroupGuestsResult { guests: AddedGroupGuest[]; already: number; noEmail: number; blocked: number }

/** `fn` for every item, at most `CHUNK` at a time. */
async function inChunks<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += CHUNK) results.push(...(await Promise.all(items.slice(i, i + CHUNK).map(fn))));
  return results;
}

async function personsOf(db: Firestore, keys: string[]): Promise<Map<string, DocumentData>> {
  const snaps = keys.length > 0 ? await db.getAll(...keys.map((key) => db.collection(PersonCollection).doc(key))) : [];
  return new Map(snaps.filter((s) => s.exists).map((s) => [s.id, s.data() as DocumentData]));
}

/** Whose access was taken away and never given back: a blocked link and no live one. */
function blockedKeys(links: JournalGuestLink[]): Set<string> {
  const live = new Set(links.filter((l) => !l.revokedAt).map((l) => l.personKey));
  return new Set(links.filter((l) => l.revokedAt && !live.has(l.personKey)).map((l) => l.personKey));
}

/**
 * The emails (normalized) of blocked guests who were invited by email. Their small person is not the member's own record, so
 * the key does not tell. Archived rows count: removing such a guest archives person and address (`releaseGuestPerson`).
 */
async function blockedEmails(db: Firestore, tx: Transaction, blocked: string[]): Promise<Set<string>> {
  const keys = blocked.filter((key) => key !== '' && !key.includes('/'));
  if (keys.length === 0) return new Set();
  const persons = await tx.getAll(...keys.map((key) => db.collection(PersonCollection).doc(key)));
  const parents = persons.filter((p) => isJournalGuestPerson(p.data()?.['tags'])).map((p) => `person.${p.id}`);
  const emails = new Set<string>();
  for (let i = 0; i < parents.length; i += 30) { // `in` takes 30 values
    const rows = await tx.get(db.collection(AddressCollection).where('parentKey', 'in', parents.slice(i, i + 30)));
    for (const row of rows.docs) emails.add(text(row.data()['email']).trim().toLowerCase());
  }
  emails.delete('');
  return emails;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * «Gruppe hinzufügen»: links for the members of a group who are no guests yet. As for a single guest (`create`), a live
 * link is kept, an expired one reopened, and no mail goes out; a member without an email is left out and counted. All
 * links are written in one transaction. Somebody whose access was blocked or who was removed before is left out and counted,
 * also when they were invited by email then: letting them in again is a decision about that one person (`create`,
 * `restore`), not a side effect of a group. Members who are gone from the tenant, deceased or technical persons are skipped
 * without a count: the person picker does not offer them either.
 */
export async function addGroupGuests(db: Firestore, caller: JournalCaller, groupKey: unknown): Promise<GroupGuestsResult> {
  if (typeof groupKey !== 'string' || groupKey === '' || groupKey.length > 200) throw new HttpsError('invalid-argument', 'groupKey');
  const { journalKey, tenantId } = caller;
  const journalRef = db.collection(JournalCollection).doc(journalKey);
  const linksRef = db.doc(`${JournalCollection}/${journalKey}/${JournalPrivateCollection}/${JournalGuestLinksDoc}`);
  const linksOf = (data: DocumentData | undefined) => (Array.isArray(data?.['links']) ? (data['links'] as JournalGuestLink[]) : []);
  const [memberships, journalSnap, linksSnap] = await Promise.all([
    db.collection(MembershipCollection).where('orgKey', '==', groupKey).get(), journalRef.get(), linksRef.get(),
  ]);
  const ofGroup = memberships.docs.map((s) => s.data() as MembershipModel)
    .filter((m) => m.orgModelType === 'group' && Array.isArray(m.tenants) && m.tenants.includes(tenantId));
  const memberKeys = groupMemberKeys(ofGroup, getTodayStr(DateFormat.StoreDate));
  if (memberKeys.length > GROUP_MEMBERS_MAX) throw new HttpsError('invalid-argument', 'group-too-large');

  const journal = journalSnap.data();
  const guests = Array.isArray(journal?.['guests']) ? (journal['guests'] as { person?: { key?: unknown } }[]) : [];
  const guestKeys = guests.map((g) => text(g?.person?.key)).filter((key) => key !== '' && !key.includes('/'));
  const authorKeys = peopleKeys(journal?.['authorKeys'], []);
  // a guest invited by email may have a link before the guest record has arrived
  const linkedKeys = peopleKeys([], linksOf(linksSnap.data()));
  const persons = await personsOf(db, [...new Set([...memberKeys, ...guestKeys, ...linkedKeys])]);
  const deps = createFirestoreDeps();
  const withEmail = (keys: string[]): Promise<GroupGuestCandidate[]> =>
    inChunks(keys, async (personKey) => ({ personKey, email: await deps.emailFor(personKey, tenantId) }));

  const invited = [...new Set([...guestKeys, ...linkedKeys])].filter((key) => isJournalGuestPerson(persons.get(key)?.['tags']));
  const members = memberKeys.filter((key) => {
    const person = persons.get(key);
    return isLivePerson(person, tenantId) && person?.['isDeceased'] !== true && person?.['isSystem'] !== true;
  });
  const split = splitGroupGuests(await withEmail(members), { personKeys: guestKeys, emails: (await withEmail(invited)).map((g) => g.email) }, authorKeys);

  const toAdd = split.add.length === 0 ? [] : await db.runTransaction(async (tx) => {
    let links = linksOf((await tx.get(linksRef)).data());
    const blocked = blockedKeys(links); // from the fresh links: another author may be blocking somebody right now
    const emails = await blockedEmails(db, tx, [...blocked]);
    const allowed = split.add.filter((g) => !blocked.has(g.personKey) && !emails.has(g.email.trim().toLowerCase()));
    const now = new Date().toISOString();
    for (const { personKey } of allowed) links = applyInvite(links, personKey, now, () => newLinkCode(() => randomBytes(16).toString('hex'))).links;
    if (allowed.length > 0) tx.set(linksRef, { links, tenants: [tenantId] }, { merge: true });
    return allowed;
  });
  const added = toAdd.map(({ personKey }) => {
    const person = persons.get(personKey);
    return { personKey, firstName: text(person?.['firstName']), lastName: text(person?.['lastName']), gender: text(person?.['gender']) };
  }).sort((a, b) => a.lastName.localeCompare(b.lastName, 'de') || a.firstName.localeCompare(b.firstName, 'de'));
  return { guests: added, already: split.already, noEmail: split.noEmail, blocked: split.add.length - toAdd.length };
}
