// apps/functions/src/person/contact-upsert.ts
import { AddressCollection, type AddressModel } from '@okr/shared-models';
import { addressIdentity, type MergeRow } from '@okr/shared-util-core';
import { hasAllowedTenant } from '@okr/shared-util-functions';

export type ContactUpsertDecision = { kind: 'none' } | { kind: 'join'; okey: string } | { kind: 'create' };

/** The channels mergePersonIntoTenant writes; each stores its value in the field of the same name. */
export type ContactChannel = 'email' | 'phone' | 'ssn' | 'dob' | 'dod';

const FAVORITE_CHANNELS: readonly string[] = ['email', 'phone'];

/**
 * Decides how a tenant's entered contact value reaches the person's addresses (spec 1.193).
 * Never an update of a value: another tenant's row is only joined (tenant added), else a new row is created.
 * `existing` = the person's rows (same parentKey). Archived rows and other channels are ignored.
 * Only a row whose tenants all belong to the person (`parentTenants`) is joined, the same guard the
 * merge trigger applies (`hasAllowedTenant`); a row the caller already carries means nothing to do.
 */
export function decideContactUpsert(
  existing: readonly MergeRow[],
  channel: string,
  value: string,
  callerTenant: string,
  parentTenants: readonly string[],
): ContactUpsertDecision {
  const wanted = addressIdentity({ addressChannel: channel, [channel]: value } as Parameters<typeof addressIdentity>[0]);
  if (!wanted) return { kind: 'none' };
  const matches = existing
    .filter((r) => r.address.isArchived !== true && r.address.addressChannel === channel && addressIdentity(r.address) === wanted)
    .sort((a, b) => a.createTimeMs - b.createTimeMs || (a.okey < b.okey ? -1 : a.okey > b.okey ? 1 : 0));
  if (matches.some((r) => (r.address.tenants ?? []).includes(callerTenant))) return { kind: 'none' };
  const joinable = matches.filter((r) => hasAllowedTenant(r.address, parentTenants));
  if (joinable.length > 0) return { kind: 'join', okey: joinable[0].okey };
  return { kind: 'create' };
}

/**
 * The patch that joins the caller to a row as read (spec 1.193): tenants ∪ caller, collectedBy ∪ caller.
 * A legacy row without `collectedBy` counts as collected by all its tenants (the rule of
 * `restrictMergePatch`), so joining never wipes the other tenants' provenance.
 */
export function joinContactPatch(
  row: Pick<Partial<AddressModel>, 'tenants' | 'collectedBy'>,
  callerTenant: string,
): { tenants: string[]; collectedBy: string[] } {
  const tenants = row.tenants ?? [];
  const union = (current: readonly string[]): string[] => [...new Set([...current, callerTenant])].sort();
  return { tenants: union(tenants), collectedBy: union(row.collectedBy ?? tenants) };
}

/**
 * Writes a resolved contact/vault value for the calling tenant (spec 1.19 Phase 4 + 1.193).
 * Joins an equal row of the person or creates one scoped to the caller; Admin SDK, bypasses rules.
 * One transaction: the join patch is computed from the row as read, and a concurrent change of the
 * person's rows retries the decision. `parentTenants` = the person's tenants (including the caller).
 */
export async function upsertTenantContact(
  db: FirebaseFirestore.Firestore,
  personId: string,
  channel: ContactChannel,
  value: string,
  callerTenant: string,
  parentTenants: readonly string[],
): Promise<void> {
  const parentKey = `person.${personId}`;
  const addresses = db.collection(AddressCollection);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(addresses.where('parentKey', '==', parentKey).where('addressChannel', '==', channel));
    const rows: MergeRow[] = snap.docs.map((d) => ({
      okey: d.id,
      createTimeMs: d.createTime?.toMillis() ?? 0,
      address: d.data() as Partial<AddressModel>,
    }));
    const decision = decideContactUpsert(rows, channel, value, callerTenant, parentTenants);
    if (decision.kind === 'none') return;
    if (decision.kind === 'join') {
      const row = rows.find((r) => r.okey === decision.okey);
      tx.update(addresses.doc(decision.okey), joinContactPatch(row?.address ?? {}, callerTenant));
      return;
    }
    tx.create(addresses.doc(), {
      addressChannel: channel, [channel]: value, parentKey,
      isFavorite: FAVORITE_CHANNELS.includes(channel), isArchived: false,
      tenants: [callerTenant], collectedBy: [callerTenant], index: '',
    });
  });
}
