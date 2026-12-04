import type { Firestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';

import { AddressCollection, AddressModel, TrainerProfileCollection } from '@okr/shared-models';
import { addressIdentity, planAddressMerge, type AddressMergeGroup, type MergeRow } from '@okr/shared-util-core';

import { parseParentKey } from './address.util';
import { chunk } from './general.util';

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
 * True when the row's tenants are non-empty and ALL belong to the parent. A row that also names a
 * foreign tenant (a caller may create one carrying its own tenant) must never take part: as survivor
 * it would pull the parent's metadata over to that tenant, as loser its deletion would confirm the value.
 */
export function hasAllowedTenant(row: Partial<AddressModel>, allowed: readonly string[]): boolean {
  const tenants = row.tenants ?? [];
  return tenants.length > 0 && tenants.every((t) => allowed.includes(t));
}

/**
 * Cross-tenant guard: the merge may add only tenants the PARENT already has. A tenant that wrote a
 * row for a person it does not belong to must not gain access to (or learn about) that person's row.
 * tenants / collectedBy = the survivor's current values ∪ (patch values ∩ allowed); nothing the
 * survivor already has is ever removed (collectedBy falls back to the survivor's tenants).
 */
export function restrictMergePatch(
  patch: AddressMergeGroup['patch'],
  survivor: Partial<AddressModel>,
  allowed: readonly string[],
): AddressMergeGroup['patch'] {
  const union = (current: readonly string[], added: readonly string[] | undefined): string[] =>
    [...new Set([...current, ...(added ?? []).filter((t) => allowed.includes(t))])].sort();
  const tenants = survivor.tenants ?? [];
  return {
    ...patch,
    tenants: union(tenants, patch.tenants),
    collectedBy: union(survivor.collectedBy ?? tenants, patch.collectedBy),
  };
}

/** The trainer-profile fields that hold an address okey; a merge must never delete a row they name. */
export const TRAINER_ADDRESS_REF_FIELDS = ['postalAddressKey', 'bankAddressKey'] as const;

/** Firestore's limit for the values of one `in` filter. */
const IN_QUERY_LIMIT = 30;

/**
 * The loser okeys a trainer profile references (spec 1.193 §5.2, same rule as the cleanup script):
 * a group with any of them is skipped, never repointed.
 */
export function referencedLoserKeys(
  loserKeys: readonly string[],
  profiles: readonly Partial<Record<(typeof TRAINER_ADDRESS_REF_FIELDS)[number], unknown>>[],
): string[] {
  const referenced = new Set<string>();
  for (const profile of profiles) {
    for (const field of TRAINER_ADDRESS_REF_FIELDS) {
      const key = profile[field];
      if (typeof key === 'string' && loserKeys.includes(key)) referenced.add(key);
    }
  }
  return loserKeys.filter((key) => referenced.has(key));
}

/**
 * Merges the live rows of one parent that share `identity` into the oldest one (spec 1.193 §5.2):
 * writes the planner's patch onto the survivor and deletes the losers, in one transaction.
 * A group whose loser a trainer profile references is skipped (logged with keys only).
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
    const parsed = parseParentKey(parentKey);
    if (!parsed) return undefined;
    const parentSnap = await tx.get(firestore.collection(parsed.parentCollection).doc(parsed.parentId));
    const allowed = parentSnap.exists ? parentSnap.data()?.['tenants'] : undefined;
    if (!Array.isArray(allowed)) return undefined;

    const snap = await tx.get(firestore.collection(AddressCollection).where('parentKey', '==', parentKey));
    // only rows already visible to one of the parent's tenants take part
    const rows: MergeRow[] = snap.docs
      .map((d) => ({ okey: d.id, createTimeMs: d.createTime.toMillis(), address: d.data() as Partial<AddressModel> }))
      .filter((r) => hasAllowedTenant(r.address, allowed));
    if (ownKey && !rows.some((r) => r.okey === ownKey)) return undefined;
    const group = planAddressMerge(rows).groups.find(
      (g) => g.identity === identity && (!ownKey || g.survivorKey === ownKey || g.loserKeys.includes(ownKey)),
    );
    if (!group) return undefined;

    // a loser a trainer profile points at must survive: skip the group, as the cleanup script does
    const profiles: Partial<Record<(typeof TRAINER_ADDRESS_REF_FIELDS)[number], unknown>>[] = [];
    for (const field of TRAINER_ADDRESS_REF_FIELDS) {
      for (const keys of chunk(group.loserKeys, IN_QUERY_LIMIT)) {
        const refSnap = await tx.get(firestore.collection(TrainerProfileCollection).where(field, 'in', keys));
        refSnap.docs.forEach((d) => profiles.push(d.data()));
      }
    }
    const referenced = referencedLoserKeys(group.loserKeys, profiles);
    if (referenced.length > 0) return { skipped: { survivorKey: group.survivorKey, referenced } };

    const survivor = rows.find((r) => r.okey === group.survivorKey);
    const patch = restrictMergePatch(group.patch, survivor?.address ?? {}, allowed);
    const previous = new Set(survivor?.address.tenants ?? []);
    tx.update(firestore.collection(AddressCollection).doc(group.survivorKey), { ...patch });
    for (const key of group.loserKeys) tx.delete(firestore.collection(AddressCollection).doc(key));
    return { group, tenantsAdded: patch.tenants.filter((t) => !previous.has(t)) };
  });
  if (!result) return undefined;
  if ('skipped' in result) {
    logger.warn('address-merge skipped: loser referenced by a trainer profile', {
      parentKey,
      channel: identity.split('|')[0],
      survivorKey: result.skipped.survivorKey,
      referencedLoserKeys: result.skipped.referenced,
    });
    return undefined;
  }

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
