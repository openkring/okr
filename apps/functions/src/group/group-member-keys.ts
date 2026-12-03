/**
 * Pure helpers for `groups/{id}.memberKeys` (spec 1.195 §4.3) — the flat, server-maintained mirror of
 * the person keys with an active membership in the group, which firestore.rules tests with `in`
 * (rules cannot query `memberships`).
 *
 * Keys keep their EXACT case: the rules compare against callerPersonKey().
 */
import type { MembershipModel } from '@okr/shared-models';
import { isActiveGroupMembership } from '@okr/project-task-util';

export type MemberKeySource = Pick<MembershipModel, 'memberKey' | 'isArchived' | 'dateOfExit' | 'orgModelType' | 'memberModelType'>;

/**
 * The memberKeys of the active person memberships (see isActiveGroupMembership): exact case, empty and
 * duplicate keys dropped, sorted so the stored mirror does not churn with the query order.
 */
export function groupMemberKeys(memberships: MemberKeySource[], today: string): string[] {
  const keys = new Set<string>();
  for (const m of memberships) {
    const key = m.memberKey;
    if (typeof key === 'string' && key !== '' && isActiveGroupMembership(m, today)) keys.add(key);
  }
  return [...keys].sort();
}

function groupKeyOf(m: Partial<MembershipModel> | undefined): string | undefined {
  if (m?.orgModelType !== 'group') return undefined;
  const key = m.orgKey;
  return typeof key === 'string' && key !== '' ? key : undefined;
}

/** The groups a membership write touches: before's and/or after's group, deduped (a moved membership touches two). */
export function affectedGroupKeys(before: Partial<MembershipModel> | undefined, after: Partial<MembershipModel> | undefined): string[] {
  const keys: string[] = [];
  for (const key of [groupKeyOf(before), groupKeyOf(after)]) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** The distinct groups of the memberships that exited yesterday (orgs skipped). */
export function groupsToReconcile(exitedYesterday: Pick<MembershipModel, 'orgKey' | 'orgModelType'>[]): string[] {
  const keys: string[] = [];
  for (const m of exitedYesterday) {
    const key = groupKeyOf(m);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}
