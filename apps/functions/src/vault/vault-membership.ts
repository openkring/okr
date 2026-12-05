// apps/functions/src/vault/vault-membership.ts
//
// Office-vault membership (spec 1.196 §6): the only writer of vaults.memberPersonKeys, handoverFrom and
// handoverUntil, and the only deleter of shares. Each change is one transaction on the vault doc: the plan is
// computed from the vault as read inside it, so the trigger, the callable and the nightly job cannot
// overwrite each other's result.
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';
import { ResponsibilityCollection, ResponsibilityModel, VaultCollection, VaultModel, VaultShareSubcollection } from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { appendLeavers } from '@okr/security-vault-util';

import type { ResponsibilityWrittenEvent } from '../responsibility/responsibility-written-event';
import { handoverOpenedRecipients, membershipPlanFor, membershipRelevantChange, membershipWrite, type VaultMembershipWrite } from './vault.decide';
import { NOTICE, sendVaultNotice } from './vault-notify';

const CTX = 'vaultMembership';

export const toResponsibility = (id: string, data: Record<string, unknown> | undefined): ResponsibilityModel | undefined =>
  data ? Object.assign(new ResponsibilityModel(''), data, { okey: id }) : undefined;

export const toVault = (snap: DocumentSnapshot): VaultModel | undefined =>
  snap.exists ? Object.assign(new VaultModel(''), snap.data(), { okey: snap.id }) : undefined;

/**
 * Applies `decide(vault)` to one vault in a transaction: writes the member fields and deletes the shares it
 * lists. `needsRotation` is set only when a share that exists is deleted (a pending person never had the key).
 * §15.4 (F7): every person whose share is deleted here is added to `leavers` (a pending person had none, so is
 * never recorded); the list the plan carries (the nightly prunes it) is the base. Returns what was written, or
 * undefined when nothing changed.
 */
export async function applyMembership(
  ref: DocumentReference,
  decide: (vault: VaultModel) => VaultMembershipWrite | undefined,
): Promise<(VaultMembershipWrite & { deleted: string[]; vault: VaultModel }) | undefined> {
  return getFirestore().runTransaction(async (tx) => {
    const vault = toVault(await tx.get(ref));
    if (!vault) return undefined;
    const w = decide(vault);
    if (!w) return undefined;
    const shareRefs = w.deleteShares.map((k) => ref.collection(VaultShareSubcollection).doc(k));
    const shares = shareRefs.length > 0 ? await tx.getAll(...shareRefs) : [];
    const existing = shares.filter((s) => s.exists);
    const now = zurichStoreDateTime();
    const leavers = appendLeavers(w.leavers, existing.map((s) => s.id), vault.keyEpoch, now);
    tx.update(ref, {
      memberPersonKeys: w.memberPersonKeys,
      handoverFrom: w.handoverFrom,
      handoverUntil: w.handoverUntil,
      needsRotation: vault.needsRotation || existing.length > 0,
      leavers,
      updatedAt: now,
    });
    for (const s of existing) tx.delete(s.ref);
    return { ...w, leavers, deleted: existing.map((s) => s.id), vault };
  });
}

/** The `vault` handler of `onResponsibilityDocWritten`: recompute the office vault(s) of this responsibility. */
export async function handleVaultMembership(event: ResponsibilityWrittenEvent): Promise<void> {
  const id = event.params['id'];
  const before = toResponsibility(id, event.data?.before.data());
  const after = toResponsibility(id, event.data?.after.data());
  if (!membershipRelevantChange(before, after)) return;
  const today = zurichStoreDate();

  const vaults = await getFirestore().collection(VaultCollection)
    .where('ownerKind', '==', 'responsibility').where('ownerKey', '==', id).get();
  for (const doc of vaults.docs) {
    const problems: string[] = [];
    // an owner of another tenant counts as deleted: membershipPlanFor removes every member (fail closed)
    const result = await applyMembership(doc.ref, (vault) => {
      const p = membershipPlanFor(vault, before, after, today);
      problems.push(...p.problems);
      return membershipWrite(vault, p.plan);
    });
    if (problems.length > 0) logger.warn(`${CTX}: vault ${doc.id} (responsibility ${id}): ${problems.join('; ')} — treated as not valid`);
    if (result) {
      logger.info(`${CTX}: vault ${doc.id}: ${result.memberPersonKeys.length} member(s), ${result.deleted.length} share(s) deleted`
        + (result.handoverFrom ? `, handover until ${result.handoverUntil}` : ''));
      // I4 (§6.4): a window just opened — ask the outgoing holder to confirm, tell the successor
      const a = after?.responsibleAvatar;
      const to = handoverOpenedRecipients(result.vault, result, a?.modelType === 'person' ? a.key : undefined);
      const tenantId = result.vault.tenants?.[0] ?? '';
      await sendVaultNotice(to.outgoing, tenantId, NOTICE.handoverOpened, `vault:${doc.id}`, CTX);
      await sendVaultNotice(to.successor, tenantId, NOTICE.handoverSuccessor, `vault:${doc.id}`, CTX);
    }
  }
}

/** Reads the responsibility that owns an office vault (undefined when it is gone). */
export async function readOwner(vault: VaultModel): Promise<ResponsibilityModel | undefined> {
  if (vault.ownerKind !== 'responsibility' || !vault.ownerKey) return undefined;
  const snap = await getFirestore().collection(ResponsibilityCollection).doc(vault.ownerKey).get();
  return toResponsibility(snap.id, snap.data());
}
