import type { Firestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';

import { AddressCollection, AddressModel } from '@okr/shared-models';
import { addressIdentity, planAddressMerge, type MergeRow } from '@okr/shared-util-core';

/**
 * Spec 1.193 §5.2: should a write to an address trigger a duplicate merge? Only when the row is
 * live, non-postal, has a usable identity, and that identity is new (created, un-archived, or its
 * value changed). Postal rows have no identity here: addressIdentity gives them none without a street,
 * and they are merged only by the explicit tool.
 */
export function shouldMergeOnWrite(before: AddressModel | undefined, after: AddressModel | undefined): boolean {
  if (!after || after.isArchived || !after.parentKey || after.addressChannel === 'postal') return false;
  const identity = addressIdentity(after);
  if (!identity) return false;
  if (!before || before.isArchived) return true;
  return addressIdentity(before) !== identity;
}

/**
 * Merges the live rows of one parent that share `identity` into the oldest one (spec 1.193 §5.2):
 * writes the planner's patch onto the survivor and deletes the losers, in one transaction.
 * `ownKey` (the row that triggered the call, when known) must be part of the group, otherwise
 * nothing is done. Logs keys and counts only, never a value, name or note.
 */
export async function mergeDuplicateAddresses(
  firestore: Firestore,
  parentKey: string,
  identity: string,
  ownKey?: string,
): Promise<{ survivorKey: string; deleted: string[] } | undefined> {
  const result = await firestore.runTransaction(async (tx) => {
    const snap = await tx.get(firestore.collection(AddressCollection).where('parentKey', '==', parentKey));
    const rows: MergeRow[] = snap.docs.map((d) => ({
      okey: d.id,
      createTimeMs: d.createTime.toMillis(),
      address: d.data() as Partial<AddressModel>,
    }));
    const group = planAddressMerge(rows).groups.find((g) => g.identity === identity);
    if (!group) return undefined;
    if (ownKey && ownKey !== group.survivorKey && !group.loserKeys.includes(ownKey)) return undefined;

    const survivor = rows.find((r) => r.okey === group.survivorKey);
    const previous = new Set(survivor?.address.tenants ?? []);
    tx.update(firestore.collection(AddressCollection).doc(group.survivorKey), { ...group.patch });
    for (const key of group.loserKeys) tx.delete(firestore.collection(AddressCollection).doc(key));
    return { group, tenantsAdded: group.patch.tenants.filter((t) => !previous.has(t)) };
  });
  if (!result) return undefined;

  const { group, tenantsAdded } = result;
  logger.info('address-merge', {
    parentKey,
    channel: identity.split('|')[0],
    survivorKey: group.survivorKey,
    loserKeys: group.loserKeys,
    tenantsAdded,
  });
  return { survivorKey: group.survivorKey, deleted: group.loserKeys };
}
