import { JOURNAL_GUEST_TAG, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import type { JournalGuestLink } from '@okr/shared-models';
import { guestLinkState } from '@okr/travel-journal-util';

import { pickExistingPerson, type AddressHit } from '../calendar/invite-guest.logic';
import { isGuestEmailShape } from './guest.logic';

/** Invitations one author may send per day, across all journals (spec 1.232 §5.7): a guard against a loop or a typo storm, not a quota. */
export const INVITES_PER_AUTHOR_PER_DAY = 20;

/** Invitations one guest may send per day in a journal, and all its guests together: anybody with a link can send them. */
export const INVITES_PER_GUEST_PER_DAY = 5;
export const GUEST_INVITES_PER_JOURNAL_PER_DAY = 20;

/** Trimmed, lower-cased email, or undefined when it does not look like one. */
export function normalizeEmail(raw: string): string | undefined {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return isGuestEmailShape(email) ? email : undefined;
}

/** What the release decision needs to know about a person (all read by `releaseGuestPerson`). */
export interface ReleaseFacts {
  tags: unknown;
  hasUser: boolean;
  liveMembership: boolean;
  /** The person's link in THIS journal: none, revoked or live. */
  linkHere: 'none' | 'revoked' | 'live';
  linkInOtherJournal: boolean;
}

/**
 * Whether `release` may archive the person: created by this feature (tag), a guest of THIS journal who has left
 * (a revoked link — never someone else's orphan, never a live guest), and used by nothing else.
 */
export function mayRelease(f: ReleaseFacts): boolean {
  const tags = typeof f.tags === 'string' ? f.tags.split(',').map((t) => t.trim()) : [];
  return tags.includes(JOURNAL_GUEST_TAG) && !f.hasUser && !f.liveMembership && f.linkHere === 'revoked' && !f.linkInOtherJournal;
}

/** Whether the person may get a link: live, and of the tenant. Read inside the link transaction (a `release` may be running). */
export function isLivePerson(person: Record<string, unknown> | undefined, tenantId: string): boolean {
  return !!person && person['isArchived'] !== true && Array.isArray(person['tenants']) && person['tenants'].includes(tenantId);
}

/**
 * Whether a guest person this feature made is gone again (`release`): no new link for it. Any other archived person
 * (a member who left) keeps its link: archiving a member never cut a guest off.
 */
export function isReleasedGuest(person: Record<string, unknown> | undefined, tenantId: string): boolean {
  const tags = typeof person?.['tags'] === 'string' ? person['tags'].split(',').map((t) => t.trim()) : [];
  return tags.includes(JOURNAL_GUEST_TAG) && !isLivePerson(person, tenantId);
}

/** A name of the invite form: trimmed, 1 to `SHORT_NAME_LENGTH` characters, else undefined. */
export function inviteName(raw: unknown): string | undefined {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return name.length >= 1 && name.length <= SHORT_NAME_LENGTH ? name : undefined;
}

/** The checked fields of an invitation, `typed` being the email as it was typed; undefined when one is missing or malformed. */
export function parseInvite(data: unknown): { typed: string; email: string; firstName: string; lastName: string } | undefined {
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const typed = typeof d['email'] === 'string' ? d['email'].trim() : '';
  const email = normalizeEmail(typed);
  const firstName = inviteName(d['firstName']);
  const lastName = inviteName(d['lastName']);
  return email && firstName && lastName ? { typed, email, firstName, lastName } : undefined;
}

/** The persons with links in this journal of which none works: blocked, signed off or run out. */
export function shutOutGuests(links: JournalGuestLink[], nowIso: string): string[] {
  const inside = new Set(links.filter((l) => guestLinkState(l, nowIso) === 'ok').map((l) => l.personKey));
  return [...new Set(links.map((l) => l.personKey))].filter((key) => !inside.has(key));
}

/**
 * The persons to reuse for a re-invite (final review of 1.232): those that already hold a link in THIS journal and
 * have a live email row of the tenant among `hits` (the address lookup by that email). Live link holders first, then
 * those whose link was revoked; within each, `pickExistingPerson` order. The author already sees these
 * guests. The caller still checks that the person is live.
 */
export function linkedGuestCandidates(hits: AddressHit[], links: { personKey: string; revokedAt?: string }[], tenantId: string): string[] {
  const liveHolders = new Set(links.filter((l) => !l.revokedAt).map((l) => l.personKey));
  const holders = new Set(links.map((l) => l.personKey));
  const ordered: string[] = [];
  for (const group of [liveHolders, holders]) {
    let rest = hits.filter((h) => typeof h.parentKey === 'string' && group.has(h.parentKey.slice('person.'.length)));
    for (let key = pickExistingPerson(rest, tenantId); key; key = pickExistingPerson(rest, tenantId)) {
      if (!ordered.includes(key)) ordered.push(key);
      rest = rest.filter((h) => h.parentKey !== `person.${key}`);
    }
  }
  return ordered;
}
