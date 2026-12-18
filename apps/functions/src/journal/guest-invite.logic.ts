import { JOURNAL_GUEST_TAG, SHORT_NAME_LENGTH } from '@okr/shared-constants';

import { isGuestEmailShape } from './guest.logic';

/** Invitations one author may send per day, across all journals (spec 1.232 §5.7): a guard against a loop or a typo storm, not a quota. */
export const INVITES_PER_AUTHOR_PER_DAY = 20;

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

/** A name of the invite form: trimmed, 1 to `SHORT_NAME_LENGTH` characters, else undefined. */
export function inviteName(raw: unknown): string | undefined {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return name.length >= 1 && name.length <= SHORT_NAME_LENGTH ? name : undefined;
}
