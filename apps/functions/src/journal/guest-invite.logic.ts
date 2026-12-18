import { SHORT_NAME_LENGTH } from '@okr/shared-constants';

import { isGuestEmailShape } from './guest.logic';

/** Invitations one author may send per day (spec 1.232 §5.7): a guard against a loop or a typo storm, not a quota. */
export const INVITES_PER_AUTHOR_PER_DAY = 20;

/** Trimmed, lower-cased email, or undefined when it does not look like one. */
export function normalizeEmail(raw: string): string | undefined {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return isGuestEmailShape(email) ? email : undefined;
}

/** Whether two addresses are the same one, ignoring case and surrounding spaces. A malformed one matches nothing. */
export function sameEmail(a: string, b: string): boolean {
  const x = normalizeEmail(a);
  return x !== undefined && x === normalizeEmail(b);
}

/** The author's invite counter of `today` (a store date) allows one more; a counter of an earlier day is spent. */
export function inviteAllowed(log: { day: string; count: number } | undefined, today: string): boolean {
  return !log || log.day !== today || log.count < INVITES_PER_AUTHOR_PER_DAY;
}

/** The counter after one more invitation today. */
export function nextInviteLog(log: { day: string; count: number } | undefined, today: string): { day: string; count: number } {
  return { day: today, count: log && log.day === today ? log.count + 1 : 1 };
}

/** A name of the invite form: trimmed, 1 to `SHORT_NAME_LENGTH` characters, else undefined. */
export function inviteName(raw: unknown): string | undefined {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return name.length >= 1 && name.length <= SHORT_NAME_LENGTH ? name : undefined;
}
