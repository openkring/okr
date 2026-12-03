import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { GroupCollection, MembershipCollection, type MembershipModel } from '@okr/shared-models';
import { addDuration, DateFormat, getTodayStr } from '@okr/shared-util-core';

import type { MembershipWrittenEvent } from '../membership/membership-written-event';
import { adminKeysNeedUpdate } from './group-admin-keys';
import { affectedGroupKeys, groupMemberKeys, groupsToReconcile, type MemberKeySource } from './group-member-keys';

/**
 * Recomputes groups/{groupKey}.memberKeys from `memberships where orgKey == groupKey` (spec 1.195 §4.3).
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
    const next = groupMemberKeys(memberships.docs.map((d) => d.data() as MemberKeySource), today);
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
 * Nightly: a membership whose dateOfExit was yesterday became inactive at midnight without any write,
 * so the trigger never saw it. Recompute the groups of those memberships.
 */
export async function runGroupMemberKeysReconcile(): Promise<void> {
  const today = getTodayStr(DateFormat.StoreDate);
  const yesterday = addDuration(today, { days: -1 });
  const snap = await getFirestore().collection(MembershipCollection).where('dateOfExit', '==', yesterday).get();
  const groupKeys = groupsToReconcile(snap.docs.map((d) => d.data() as Pick<MembershipModel, 'orgKey' | 'orgModelType'>));
  for (const groupKey of groupKeys) {
    await recomputeGroupMemberKeys(groupKey, today);
  }
  logger.info('groupMemberKeysReconcile: done', { yesterday, exited: snap.size, groups: groupKeys.length });
}
