// apps/functions/src/person/contact-upsert.ts
import { FieldValue } from 'firebase-admin/firestore';

import { AddressCollection } from '@okr/shared-models';
import { addressIdentity, type MergeRow } from '@okr/shared-util-core';

export type ContactUpsertDecision = { kind: 'none' } | { kind: 'join'; okey: string } | { kind: 'create' };

/** The channels mergePersonIntoTenant writes; each stores its value in the field of the same name. */
export type ContactChannel = 'email' | 'phone' | 'ssn' | 'dob' | 'dod';

const FAVORITE_CHANNELS: readonly string[] = ['email', 'phone'];

/**
 * Decides how a tenant's entered contact value reaches the person's addresses (spec 1.193).
 * Never an update of a value: another tenant's row is only joined (tenant added), else a new row is created.
 * `existing` = the person's rows (same parentKey). Archived rows and other channels are ignored.
 */
export function decideContactUpsert(
  existing: readonly MergeRow[],
  channel: string,
  value: string,
  callerTenant: string,
): ContactUpsertDecision {
  const wanted = addressIdentity({ addressChannel: channel, [channel]: value } as Parameters<typeof addressIdentity>[0]);
  if (!wanted) return { kind: 'none' };
  const matches = existing
    .filter((r) => r.address.isArchived !== true && r.address.addressChannel === channel && addressIdentity(r.address) === wanted)
    .sort((a, b) => a.createTimeMs - b.createTimeMs || (a.okey < b.okey ? -1 : a.okey > b.okey ? 1 : 0));
  if (matches.some((r) => (r.address.tenants ?? []).includes(callerTenant))) return { kind: 'none' };
  if (matches.length > 0) return { kind: 'join', okey: matches[0].okey };
  return { kind: 'create' };
}

/**
 * Writes a resolved contact/vault value for the calling tenant (spec 1.19 Phase 4 + 1.193).
 * Joins an equal row of the person or creates one scoped to the caller; Admin SDK, bypasses rules.
 */
export async function upsertTenantContact(
  db: FirebaseFirestore.Firestore,
  personId: string,
  channel: ContactChannel,
  value: string,
  callerTenant: string,
): Promise<void> {
  const parentKey = `person.${personId}`;
  const snap = await db.collection(AddressCollection)
    .where('parentKey', '==', parentKey).where('addressChannel', '==', channel).get();
  const rows: MergeRow[] = snap.docs.map((d) => ({
    okey: d.id,
    createTimeMs: d.createTime?.toMillis() ?? 0,
    address: d.data(),
  }));
  const decision = decideContactUpsert(rows, channel, value, callerTenant);
  if (decision.kind === 'none') return;
  if (decision.kind === 'join') {
    await db.collection(AddressCollection).doc(decision.okey).update({
      tenants: FieldValue.arrayUnion(callerTenant),
      collectedBy: FieldValue.arrayUnion(callerTenant),
    });
    return;
  }
  await db.collection(AddressCollection).add({
    addressChannel: channel, [channel]: value, parentKey,
    isFavorite: FAVORITE_CHANNELS.includes(channel), isArchived: false,
    tenants: [callerTenant], collectedBy: [callerTenant], index: '',
  });
}
