import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { GroupCollection, MembershipCollection, type MembershipModel } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import type { MembershipWrittenEvent } from '../membership/membership-written-event';
import { adminKeysNeedUpdate } from './group-admin-keys';
import { affectedGroupKeys, groupMemberKeys, groupMemberKeysChanged, groupsToReconcile, groupTenantsChanged, reconcileWindowStart, type MemberKeySource } from './group-member-keys';
import type { GroupWrittenEvent } from './group-written-event';

/**
 * Recomputes groups/{groupKey}.memberKeys from `memberships where orgKey == groupKey` (spec 1.195 §4.3),
 * counting only memberships that share a tenant with the group.
 * Runs in a transaction so two concurrent membership writes cannot leave a stale mirror behind; writes
 * only when the value differs (no churn, and the group trigger's own handlers stay quiet). A missing
 * group is a no-op.
 */
export async function recomputeGroupMemberKeys(groupKey: string, today: string): Promise<void> {
  const db = getFirestore();
  const groupRef = db.collection(GroupCollection).doc(groupKey);
  const membershipsQuery = db.collection(MembershipCollection).where('orgKey', '==', groupKey);
  const result = await db.runTransaction(async (tx) => {
    const group = await tx.get(groupRef);
    if (!group.exists) return undefined;
    const memberships = await tx.get(membershipsQuery);
    const groupTenants = group.get('tenants') as string[] | undefined;
    const next = groupMemberKeys(memberships.docs.map((d) => d.data() as MemberKeySource), today, groupTenants);
    const current = group.get('memberKeys') as string[] | undefined;
    if (!adminKeysNeedUpdate(current, next)) return undefined;
    tx.update(groupRef, { memberKeys: next });
    return next.length;
  });
  if (result !== undefined) logger.info('groupMemberKeys: memberKeys synced', { groupKey, count: result });
}

/** Membership trigger handler: recomputes the group(s) the written membership belonged to before and/or after. */
export async function handleGroupMemberKeys(event: MembershipWrittenEvent): Promise<void> {
  const before = event.data?.before?.exists ? (event.data.before.data() as Partial<MembershipModel>) : undefined;
  const after = event.data?.after?.exists ? (event.data.after.data() as Partial<MembershipModel>) : undefined;
  const groupKeys = affectedGroupKeys(before, after);
  if (groupKeys.length === 0) return;
  const today = getTodayStr(DateFormat.StoreDate);
  for (const groupKey of groupKeys) {
    await recomputeGroupMemberKeys(groupKey, today);
  }
}

/**
 * Group trigger handler (onGroupDocWritten): recomputes memberKeys when a group write changed
 * - the group's `tenants` (detach, shared to another tenant): memberKeys keeps only memberships that
 *   share a tenant with the group;
 * - `memberKeys` itself: an app released before 1.195 merges the memberKeys it loaded back on save,
 *   which would silently revert the mirror (final review I3). The mirror's own write also lands here;
 *   the recompute then finds the value current and writes nothing, so it cannot loop.
 * Every other group write is a no-op.
 */
export async function handleGroupWriteMemberKeys(event: GroupWrittenEvent): Promise<void> {
  const before = event.data?.before?.exists ? event.data.before.data() : undefined;
  const after = event.data?.after?.exists ? event.data.after.data() : undefined;
  if (!groupTenantsChanged(before, after) && !groupMemberKeysChanged(before, after)) return;
  await recomputeGroupMemberKeys(event.params.groupId, getTodayStr(DateFormat.StoreDate));
}

/**
 * Nightly: a membership whose dateOfExit has passed turned inactive at midnight without any write, so
 * the trigger never saw it. Recomputes each group with an exit in the last RECONCILE_WINDOW_DAYS days
 * once — the window catches up on missed runs; a group already in sync is not written.
 */
export async function runGroupMemberKeysReconcile(): Promise<void> {
  const today = getTodayStr(DateFormat.StoreDate);
  const from = reconcileWindowStart(today);
  const snap = await getFirestore()
    .collection(MembershipCollection)
    .where('dateOfExit', '>=', from)
    .where('dateOfExit', '<', today)
    .get();
  const groupKeys = groupsToReconcile(
    snap.docs.map((d) => d.data() as Pick<MembershipModel, 'orgKey' | 'orgModelType' | 'dateOfExit'>),
    today,
  );
  for (const groupKey of groupKeys) {
    await recomputeGroupMemberKeys(groupKey, today);
  }
  logger.info('groupMemberKeysReconcile: done', { from, today, exited: snap.size, groups: groupKeys.length });
}
