/**
 * Pure part of the callable `inviteGuestByEmail` (spec 1.191 §5): input validation, the choice of an
 * existing person, the event checks and the documents written. No Firestore and no firebase-functions
 * here — `invite-guest.ts` gathers the facts and writes.
 */
import { COMMENT_LENGTH, EMAIL_LENGTH, JOURNAL_GUEST_TAG, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { AddressModel, AvatarInfo, InvitationModel, PersonModel, PrivacyUsage } from '@okr/shared-models';
import { addIndexElement, getFullName, getCaleventLastDay } from '@okr/shared-util-core';

import { isValidCalEventKey } from './online-meeting.logic';

export type InviteGuestInput = { caleventKey: string; firstName: string; lastName: string; email: string; note?: string };
export type InviteGuestRefusal = 'not-allowed' | 'event-over' | 'already-invited' | 'invalid';
export type InviteGuestResult = { ok: true } | { ok: false; reason: InviteGuestRefusal };

/**
 * The tag key a person gets when this callable creates it (spec §9). Tag keys are i18n keys
 * (`@tag.<name>`, tag-model skill; the definition is seeded by Task 8). A reused person keeps their tags.
 */
export const GUEST_TAG = '@tag.guest';
const PERSON_PREFIX = 'person.';
/** Same shape as the other server-side email checks (billing/options.ts). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The form of an email address that is stored and matched: trimmed and lower-cased. */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function trimmedString(v: unknown): string | undefined {
  return typeof v === 'string' ? v.trim() : undefined;
}

/**
 * The callable's input, trimmed, or undefined when anything is missing or out of bounds. Name caps
 * are the person form's (`SHORT_NAME_LENGTH`), the note cap is `COMMENT_LENGTH`. The email is kept
 * as typed (trimmed): the lookup also searches that spelling.
 */
export function validateInviteGuestInput(i: unknown): InviteGuestInput | undefined {
  if (!i || typeof i !== 'object') return undefined;
  const r = i as Record<string, unknown>;
  if (!isValidCalEventKey(r['caleventKey'])) return undefined;
  const firstName = trimmedString(r['firstName']);
  const lastName = trimmedString(r['lastName']);
  const email = trimmedString(r['email']);
  const note = r['note'] === undefined || r['note'] === null ? '' : r['note'];
  if (!firstName || firstName.length > SHORT_NAME_LENGTH) return undefined;
  if (!lastName || lastName.length > SHORT_NAME_LENGTH) return undefined;
  if (!email || email.length > EMAIL_LENGTH || !EMAIL_RE.test(email)) return undefined;
  if (typeof note !== 'string' || note.length > COMMENT_LENGTH) return undefined;
  return { caleventKey: r['caleventKey'] as string, firstName, lastName, email, note };
}

export type AddressHit = { parentKey: string; tenants: string[]; isArchived?: boolean; addressChannel?: string; isFavorite?: boolean };

/**
 * The person to reuse among the address rows both lookups returned: an email row of the tenant, not
 * archived, owned by a person. Deterministic when several persons share the address: a favourite row
 * first, then the lowest person key.
 */
export function pickExistingPerson(addresses: AddressHit[], tenantId: string): string | undefined {
  const hits = addresses
    .filter((a) => a.addressChannel === 'email' && a.isArchived !== true)
    .filter((a) => Array.isArray(a.tenants) && a.tenants.includes(tenantId))
    .filter((a) => typeof a.parentKey === 'string' && a.parentKey.startsWith(PERSON_PREFIX) && a.parentKey.length > PERSON_PREFIX.length)
    .map((a) => ({ key: a.parentKey.substring(PERSON_PREFIX.length), fav: a.isFavorite === true }))
    .sort((a, b) => (a.fav === b.fav ? a.key.localeCompare(b.key) : a.fav ? -1 : 1));
  return hits[0]?.key;
}

/** Whether a person's tags (`PersonModel.tags`, comma-separated) mark a guest made by the journal's email invite. */
export function isJournalGuestPerson(tags: unknown): boolean {
  return typeof tags === 'string' && tags.split(',').map((t) => t.trim()).includes(JOURNAL_GUEST_TAG);
}

/**
 * Among the live persons an email lookup found (in `pickExistingPerson` order), the one to reuse: the first that is
 * not a journal guest (the journal's email invite makes a tagged copy for authors who may not look up, spec 1.232
 * R12 — a later lookup must find the real member, not that copy); a tagged one only when nothing else matches.
 */
export function preferMember(candidates: { key: string; tags: unknown }[]): string | undefined {
  return (candidates.find((c) => !isJournalGuestPerson(c.tags)) ?? candidates[0])?.key;
}

/** A plain object without `okey` (the document id) and without undefined fields (Firestore rejects them). */
function toDoc<T extends { okey: string }>(model: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(model).filter(([k, v]) => k !== 'okey' && v !== undefined));
}

/** Mirror of getPersonIndex (subject-person-util reaches Angular) — keep field order in sync; the spec compares. */
function personIndex(p: PersonModel): string {
  let index = '';
  index = addIndexElement(index, 'n', p.lastName);
  index = addIndexElement(index, 'z', p.favZipCode);
  index = addIndexElement(index, 'fn', p.firstName);
  index = addIndexElement(index, 'bx', p.bexioId);
  index = addIndexElement(index, 'nn', p.nickname ?? '');
  index = addIndexElement(index, 'mn', p.maidenName ?? '');
  return index;
}

/**
 * The new guest person: names, the tenant, tag `guest`. Somebody invited from outside has agreed to
 * nothing, so their contact data is hidden from members (as for a newsletter-only person, spec 1.169 R21);
 * the vault rule already limits the raw address to privileged users and the person.
 */
export function guestPersonDoc(i: InviteGuestInput, tenantId: string): Record<string, unknown> {
  const p = new PersonModel(tenantId);
  p.firstName = i.firstName;
  p.lastName = i.lastName;
  p.tenants = [tenantId];
  p.tags = GUEST_TAG;
  p.isArchived = false;
  p.usageEmail = PrivacyUsage.Protected;
  p.usagePostalAddress = PrivacyUsage.Protected;
  p.usagePhone = PrivacyUsage.Protected;
  p.index = personIndex(p);
  return toDoc(p);
}

/** The guest's favourite email address (`parentKey: 'person.<key>'`, address-model skill). */
export function guestAddressDoc(personKey: string, i: InviteGuestInput, tenantId: string): Record<string, unknown> {
  const a = new AddressModel(tenantId);
  a.addressChannel = 'email';
  a.email = normalizeEmail(i.email);
  a.parentKey = `${PERSON_PREFIX}${personKey}`;
  a.isFavorite = true;
  a.isArchived = false;
  a.tenants = [tenantId];
  // mirror of getAddressIndex for the email channel (subject-address-util reaches Angular)
  a.index = `n:${a.email} p:${a.parentKey} o:${getFullName(i.firstName, i.lastName).trim()}`;
  return toDoc(a);
}

/**
 * The invitation exactly as `CalEventStore.invitePersons` writes it. Invitee names are the ones the
 * caller typed, for a reused person too — the stored name of a known address is never handed back.
 */
export function guestInvitationDoc(args: {
  personKey: string;
  i: InviteGuestInput;
  inviter: { key: string; firstName: string; lastName: string };
  event: { okey: string; name: string; startDate: string };
  tenantId: string;
  now: string;
}): Record<string, unknown> {
  const inv = new InvitationModel(args.tenantId);
  inv.tenants = [args.tenantId];
  inv.isArchived = false;
  inv.inviteeKey = args.personKey;
  inv.inviteeFirstName = args.i.firstName;
  inv.inviteeLastName = args.i.lastName;
  inv.notes = args.i.note ?? '';
  inv.inviterKey = args.inviter.key;
  inv.inviterFirstName = args.inviter.firstName;
  inv.inviterLastName = args.inviter.lastName;
  inv.caleventKey = args.event.okey;
  inv.name = args.event.name;
  inv.date = args.event.startDate;
  inv.state = 'pending';
  inv.sentAt = args.now;
  // Same elements, same order as getInvitationIndex (@okr/relationship-invitation-util, Angular-bound).
  let index = '';
  index = addIndexElement(index, 'i', `${inv.inviteeFirstName} ${inv.inviteeLastName}`.trim());
  index = addIndexElement(index, 'd', inv.date);
  index = addIndexElement(index, 'n', inv.name);
  inv.index = index;
  return toDoc(inv);
}

/** The attendee avatar `addInvitedAttendee` gets — same names as the invitation. */
export function guestAvatar(personKey: string, i: InviteGuestInput): AvatarInfo {
  return { key: personKey, name1: i.firstName, name2: i.lastName, modelType: 'person', type: '', subType: '', label: '' };
}

export type GuestEventFacts = {
  tenants?: string[];
  startDate?: string;
  endDate?: string;
  isArchived?: boolean;
  isLocked?: boolean;
  state?: string;
};

/**
 * Why the event takes no guest, or undefined. Missing, foreign, archived, cancelled or locked
 * (invitations frozen; `onInvitationCreated` would not send either) → `not-allowed`; last day before
 * today (StoreDate, Zurich) → `event-over`.
 */
export function eventRefusal(event: GuestEventFacts | undefined, tenantId: string, today: string): 'not-allowed' | 'event-over' | undefined {
  if (!event || !tenantId || !(event.tenants ?? []).includes(tenantId)) return 'not-allowed';
  if (event.isArchived === true || event.isLocked === true || event.state === 'cancelled') return 'not-allowed';
  if (getCaleventLastDay({ startDate: event.startDate ?? '', endDate: event.endDate }) < today) return 'event-over';
  return undefined;
}

/** Whether one of these invitations (same person, same event) is still live in the tenant. */
export function hasOpenInvitation(invitations: { isArchived?: boolean; tenants?: string[] }[], tenantId: string): boolean {
  return invitations.some((inv) => inv.isArchived !== true && (inv.tenants ?? []).includes(tenantId));
}

/**
 * Whether the caller may have an existing person found by email. Only somebody who may already read
 * the addresses vault of the tenant — `canReadVault` in firestore.rules: privileged, admin or
 * memberAdmin. For everybody else a reuse would put the owner's person key into `attendees[]` and the
 * invitation (readable by every member) and so turn the dialog into an email→person lookup that
 * bypasses the vault; they always get a new guest person instead (spec §10, review finding S2).
 */
export function mayReuseByEmail(roles: unknown): boolean {
  if (!roles || typeof roles !== 'object') return false;
  const r = roles as Record<string, unknown>;
  return r['privileged'] === true || r['admin'] === true || r['memberAdmin'] === true;
}

/** Whether the person is already on the event's attendee list, in any state. */
export function alreadyAttending(attendees: { person?: { key?: string } }[] | undefined, personKey: string): boolean {
  if (!personKey) return false;
  return (attendees ?? []).some((a) => a?.person?.key === personKey);
}
