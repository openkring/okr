/**
 * Callable `inviteGuestByEmail` (spec 1.191 §5): an organiser invites an outside person by name and
 * email. Finds or creates a lightweight guest person (tag `guest`) with that email, then writes the
 * invitation exactly as the app does, so `onInvitationCreated` sends the email — no second send path.
 *
 * It is a callable because the client may not read other people's email addresses (PII vault) and
 * so cannot de-duplicate. The answer is the same whether the address was known: no oracle (§10).
 * Never log the email, the names or the guest's keys.
 */
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { AddressCollection, CalEventCollection, InvitationCollection, PersonCollection, type Attendee, type UserModel } from '@okr/shared-models';
import { generateRandomString, hasRole, isExternalCalevent, zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { addInvitedAttendee, mayChangeCalevent } from '@okr/calendar-calevent-util';

import { checkRateLimit } from '../matrix-simple/shared';
import {
  alreadyAttending, eventRefusal, guestAddressDoc, guestAvatar, guestInvitationDoc, guestPersonDoc, hasOpenInvitation, isJournalGuestPerson, mayReuseByEmail,
  normalizeEmail, pickExistingPerson, preferMember, validateInviteGuestInput, type AddressHit, type InviteGuestResult,
} from './invite-guest.logic';

import { onSecureCall } from '../_shared/secure-call';
const CF_NAME = 'inviteGuestByEmail';
const RATE_LIMIT_MAX = 50;
const RATE_LIMIT_WINDOW_MS = 86_400_000;

type Doc = Record<string, any>;

/** Admin of a group owning one of the event's calendars (`calendars/{k}.owner` = `group.<key>`), in the tenant. */
export async function isCalendarGroupAdmin(db: Firestore, calendarKeys: string[], personKey: string, tenantId: string): Promise<boolean> {
  if (!personKey) return false;
  for (const calKey of calendarKeys) {
    if (!calKey || calKey.includes('/')) continue;
    const cal = (await db.collection('calendars').doc(calKey).get()).data();
    const owner: string = cal?.['owner'] ?? '';
    if (!owner.startsWith('group.') || !((cal?.['tenants'] ?? []) as string[]).includes(tenantId)) continue;
    if (await isGroupAdminInTenant(db, owner.slice('group.'.length), personKey, tenantId)) return true;
  }
  return false;
}

/** Admin (`groups/{k}.admins[].key`) of the group `groupKey`, which must belong to the tenant. */
export async function isGroupAdminInTenant(db: Firestore, groupKey: string, personKey: string, tenantId: string): Promise<boolean> {
  if (!personKey || !groupKey || groupKey.includes('/') || groupKey === '.' || groupKey === '..') return false;
  const group = (await db.collection('groups').doc(groupKey).get()).data();
  if (!group || !((group['tenants'] ?? []) as string[]).includes(tenantId)) return false;
  return ((group['admins'] ?? []) as Doc[]).some((a) => a?.['key'] === personKey);
}

/** Trainer of the event's course (`courses/{courseKey}.trainerKeys`), in the tenant. */
export async function isCourseTrainer(db: Firestore, courseKey: string, personKey: string, tenantId: string): Promise<boolean> {
  if (!personKey || !courseKey || courseKey.includes('/')) return false;
  const course = (await db.collection('courses').doc(courseKey).get()).data();
  if (!course || !((course['tenants'] ?? []) as string[]).includes(tenantId)) return false;
  return ((course['trainerKeys'] ?? []) as string[]).includes(personKey);
}

/** Both spellings (normalised and as typed), two single-field equality queries — no composite index. */
export async function findExistingPerson(db: Firestore, typedEmail: string, tenantId: string): Promise<string | undefined> {
  const spellings = [...new Set([normalizeEmail(typedEmail), typedEmail.trim()])];
  const snaps = await Promise.all(spellings.map((e) => db.collection(AddressCollection).where('email', '==', e).get()));
  let hits = snaps.flatMap((s) => s.docs.map((d) => d.data() as AddressHit));
  // the address row may outlive its person: skip a missing, archived or foreign person and try the next.
  // A member wins over a journal-guest copy with the same address (`preferMember`): stop at the first member.
  const live: { key: string; tags: unknown }[] = [];
  for (let key = pickExistingPerson(hits, tenantId); key; key = pickExistingPerson(hits, tenantId)) {
    const person = key.includes('/') ? undefined : (await db.collection(PersonCollection).doc(key).get()).data();
    if (person && person['isArchived'] !== true && ((person['tenants'] ?? []) as string[]).includes(tenantId)) {
      live.push({ key, tags: person['tags'] });
      if (!isJournalGuestPerson(person['tags'])) break;
    }
    const seen = `person.${key}`;
    hits = hits.filter((h) => h.parentKey !== seen);
  }
  return preferMember(live);
}

export const inviteGuestByEmail = onSecureCall('inviteGuestByEmail',
  { region: 'europe-west6', enforceAppCheck: true, cors: true },
  async (request): Promise<InviteGuestResult> => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'Must be authenticated');
    const input = validateInviteGuestInput(request.data);
    if (!input) return { ok: false, reason: 'invalid' };
    checkRateLimit(uid, CF_NAME, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);

    const db = getFirestore();
    const user = (await db.collection('users').doc(uid).get()).data();
    if (!user || user['isArchived'] === true) return { ok: false, reason: 'not-allowed' };
    const tenantId: string = ((user['tenants'] ?? []) as string[])[0] ?? '';
    const personKey: string = user['personKey'] ?? '';

    const eventRef = db.collection(CalEventCollection).doc(input.caleventKey);
    const ev = (await eventRef.get()).data();
    const refusal = eventRefusal(ev, tenantId, zurichStoreDate());
    if (refusal || !ev) return { ok: false, reason: refusal ?? 'not-allowed' };

    // roles live on users/{uid}.roles (role claims are never minted)
    const roleHolder = { roles: user['roles'] ?? {} } as UserModel;
    const allowed = mayChangeCalevent({
      isEventAdmin: hasRole('eventAdmin', roleHolder),
      isPrivileged: hasRole('privileged', roleHolder),
      isPageGroupAdmin: false, // no page context on the server
      isCalendarGroupAdmin: await isCalendarGroupAdmin(db, (ev['calendars'] ?? []) as string[], personKey, tenantId),
      isCourseTrainer: await isCourseTrainer(db, ev['courseKey'] ?? '', personKey, tenantId),
      isResponsible: !!personKey && ((ev['responsiblePersons'] ?? []) as Doc[]).some((p) => p?.['key'] === personKey),
      isExternal: isExternalCalevent(ev),
    });
    if (!allowed) return { ok: false, reason: 'not-allowed' };

    // Only a vault reader may have an existing person found by email; for everybody else no lookup
    // runs at all and a new guest person is created, so the answer and the data written reveal nothing.
    const existingKey = mayReuseByEmail(user['roles']) ? await findExistingPerson(db, input.email, tenantId) : undefined;
    if (existingKey) {
      const invSnap = await db.collection(InvitationCollection)
        .where('inviteeKey', '==', existingKey)
        .where('caleventKey', '==', input.caleventKey)
        .get();
      if (hasOpenInvitation(invSnap.docs.map((d) => d.data()), tenantId)) return { ok: false, reason: 'already-invited' };
      // on the event without a live invitation (joined, answered, withdrawn invitation): nothing to write, no email
      if (alreadyAttending((ev['attendees'] ?? []) as Attendee[], existingKey)) return { ok: true };
    }

    // ids are fixed before the transaction, so a retried attempt writes the same documents
    const personRef = existingKey ? undefined : db.collection(PersonCollection).doc();
    const guestKey = existingKey ?? personRef?.id ?? '';
    const addressRef = existingKey ? undefined : db.collection(AddressCollection).doc();
    // same id shape as the app: 18 random characters + a 2-digit index
    const invitationRef = db.collection(InvitationCollection).doc(`${generateRandomString(18)}00`);
    const invitation = guestInvitationDoc({
      personKey: guestKey,
      i: input,
      inviter: { key: personKey, firstName: user['firstName'] ?? '', lastName: user['lastName'] ?? '' },
      event: { okey: input.caleventKey, name: ev['name'] ?? '', startDate: ev['startDate'] ?? '' },
      tenantId,
      now: zurichStoreDateTime(),
    });

    // The attendee list is read and written in one transaction with the invitation, like recordAnswer
    // in answer.ts: a link answer committed in between makes this attempt retry instead of being overwritten.
    await db.runTransaction(async (tx) => {
      const fresh = (await tx.get(eventRef)).data();
      const current = (fresh?.['attendees'] ?? []) as Attendee[];
      if (existingKey && alreadyAttending(current, existingKey)) return;
      if (personRef && addressRef) {
        tx.create(personRef, guestPersonDoc(input, tenantId));
        tx.create(addressRef, guestAddressDoc(guestKey, input, tenantId));
      }
      tx.create(invitationRef, invitation);
      tx.update(eventRef, { attendees: addInvitedAttendee(current, guestAvatar(guestKey, input)) });
    });

    logger.info(CF_NAME, { tenant: tenantId });
    return { ok: true };
  },
);
