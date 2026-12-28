import { MembershipModel } from '@okr/shared-models';
import { isActiveMembership } from '@okr/shared-util-core';

/** A member of a group who may become a guest; `email` '' when the person has none. */
export interface GroupGuestCandidate { personKey: string; email: string }

/** Who a group adds to a journal's guests, and how many of its members were left out. */
export interface GroupGuestSplit<T extends GroupGuestCandidate> { add: T[]; already: number; noEmail: number }

/**
 * The person keys behind the memberships of a group: persons only, who are members on `today` (StoreDate) and alive.
 * Each once, in the given order.
 */
export function groupMemberKeys(
  memberships: Pick<MembershipModel, 'memberKey' | 'memberModelType' | 'memberIsDeceased' | 'isArchived' | 'dateOfExit'>[], today: string,
): string[] {
  return [...new Set(memberships
    .filter((m) => m.memberModelType === 'person' && !!m.memberKey && !(m.memberIsDeceased ?? false) && isActiveMembership(m, today))
    .map((m) => m.memberKey))];
}

/**
 * Splits the members of a group for «Gruppe hinzufügen». Somebody on the guest list is counted in `already` and never
 * added again, also when their access is blocked. `listed.emails` are those of the guests invited by email alone: their
 * person record is a small one of its own, so a member with the same address is the same guest. Emails are not compared
 * between other persons, as a couple may share one. Authors are left out without a count.
 */
export function splitGroupGuests<T extends GroupGuestCandidate>(
  members: T[], listed: { personKeys: string[]; emails: string[] }, authorKeys: string[],
): GroupGuestSplit<T> {
  const normalized = (email: string) => email.trim().toLowerCase();
  const listedKeys = new Set(listed.personKeys);
  const listedEmails = new Set(listed.emails.map(normalized).filter((e) => e !== ''));
  const seen = new Set(authorKeys);
  const split: GroupGuestSplit<T> = { add: [], already: 0, noEmail: 0 };
  for (const member of members) {
    if (seen.has(member.personKey)) continue;
    seen.add(member.personKey);
    const email = normalized(member.email);
    if (listedKeys.has(member.personKey) || listedEmails.has(email)) split.already += 1;
    else if (email === '') split.noEmail += 1;
    else split.add.push(member);
  }
  return split;
}
