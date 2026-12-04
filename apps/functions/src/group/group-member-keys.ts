/**
 * Pure helpers for `groups/{id}.memberKeys` (spec 1.195 §4.3) — the flat, server-maintained mirror of
 * the person keys with an active membership in the group, which firestore.rules tests with `in`
 * (rules cannot query `memberships`).
 *
 * Keys keep their EXACT case: the rules compare against callerPersonKey().
 */
import type { MembershipModel } from '@okr/shared-models';
import { addDuration } from '@okr/shared-util-core';
import { isActiveGroupMembership } from '@okr/project-task-util';

export type MemberKeySource = Pick<MembershipModel, 'memberKey' | 'isArchived' | 'dateOfExit' | 'orgModelType' | 'memberModelType' | 'tenants'>;

/** How many days back the nightly reconcile looks for exits, so a missed run is caught up. */
export const RECONCILE_WINDOW_DAYS = 7;

/** True when the membership shares at least one tenant with the group. Missing tenants never match. */
export function sharesTenant(membershipTenants: string[] | undefined, groupTenants: string[] | undefined): boolean {
  if (!Array.isArray(membershipTenants) || !Array.isArray(groupTenants)) return false;
  return membershipTenants.some((t) => typeof t === 'string' && t !== '' && groupTenants.includes(t));
}

/**
 * The memberKeys of the active person memberships (see isActiveGroupMembership) that share a tenant
 * with the group: exact case, empty and duplicate keys dropped, sorted so the stored mirror does not
 * churn with the query order. The tenant check keeps a membership written under another tenant with
 * the same orgKey from granting access to this group's lists.
 */
export function groupMemberKeys(memberships: MemberKeySource[], today: string, groupTenants: string[] | undefined): string[] {
  const keys = new Set<string>();
  for (const m of memberships) {
    const key = m.memberKey;
    if (typeof key !== 'string' || key === '') continue;
    if (!sharesTenant(m.tenants, groupTenants)) continue;
    if (isActiveGroupMembership(m, today)) keys.add(key);
  }
  return [...keys].sort();
}

function groupKeyOf(m: Partial<MembershipModel> | undefined): string | undefined {
  if (m?.orgModelType !== 'group') return undefined;
  const key = m.orgKey;
  return typeof key === 'string' && key !== '' ? key : undefined;
}

/**
 * True when a group write changed the group's tenants (order-insensitive, duplicates ignored), so
 * memberKeys — which counts only memberships sharing a tenant with the group — must be recomputed.
 * A create (no `before`) or a delete (no `after`) is false: a new group has no memberships yet, a
 * deleted one has no mirror. The mirror's own `memberKeys` write leaves `tenants` alone, so it is false.
 */
export function groupTenantsChanged(before: { tenants?: unknown } | undefined, after: { tenants?: unknown } | undefined): boolean {
  if (!before || !after) return false;
  const set = (v: unknown) => new Set(Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);
  const a = set(before.tenants);
  const b = set(after.tenants);
  return a.size !== b.size || [...a].some((t) => !b.has(t));
}

/**
 * True when a group write changed `memberKeys` itself (order-insensitive, duplicates ignored). The
 * mirror's own write is one, and so is a stale value written back by a client that does not strip the
 * field (an app released before 1.195 merges the memberKeys it loaded). Recomputing then repairs the
 * stale value; after the mirror's own write the recompute finds nothing to change and writes nothing,
 * so there is no loop. Create and delete are false, as in groupTenantsChanged.
 */
export function groupMemberKeysChanged(before: { memberKeys?: unknown } | undefined, after: { memberKeys?: unknown } | undefined): boolean {
  if (!before || !after) return false;
  const set = (v: unknown) => new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []);
  const a = set(before.memberKeys);
  const b = set(after.memberKeys);
  return a.size !== b.size || [...a].some((k) => !b.has(k));
}

/** The groups a membership write touches: before's and/or after's group, deduped (a moved membership touches two). */
export function affectedGroupKeys(before: Partial<MembershipModel> | undefined, after: Partial<MembershipModel> | undefined): string[] {
  const keys: string[] = [];
  for (const key of [groupKeyOf(before), groupKeyOf(after)]) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** The first StoreDate of the reconcile window: exits on or after it and before today are recomputed. */
export function reconcileWindowStart(today: string): string {
  return addDuration(today, { days: -RECONCILE_WINDOW_DAYS });
}

/**
 * The distinct groups of the memberships whose dateOfExit lies in [today - RECONCILE_WINDOW_DAYS, today)
 * — they turned inactive at a midnight without any write (orgs skipped). The window catches up on
 * missed nightly runs; recomputing an already correct group writes nothing.
 */
export function groupsToReconcile(exited: Pick<MembershipModel, 'orgKey' | 'orgModelType' | 'dateOfExit'>[], today: string): string[] {
  const from = reconcileWindowStart(today);
  const keys: string[] = [];
  for (const m of exited) {
    const exit = m.dateOfExit ?? '';
    if (exit === '' || exit < from || exit >= today) continue;
    const key = groupKeyOf(m);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}
