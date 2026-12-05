// apps/functions/src/vault/vault-nightly.ts
//
// The nightly vault job (`vaultWindows` in NIGHTLY_JOBS, 03:15 Zurich; spec 1.196 §9.1 vaultDelegateWindow):
// 1. ends handover windows past their last day (share deleted, needsRotation, trustees told: recovery needed),
// 2. opens and closes delegate and office access by today's validity dates,
// 3. expires recovery requests older than 7 days (onVaultRecoveryWritten then tells everyone),
// 4. drops leavers older than 180 days (§15.4),
// 5. ends open trustee changes (§15.2): one of a backup key that was replaced meanwhile is cancelled (it can never
//    finish and would block new proposals), one older than 7 days expires and old ∪ new trustees are told.
// An owner of another tenant counts as deleted (membershipPlanFor): every member goes.
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { VaultBackupKeyCollection, VaultCollection, VaultRecoveryCollection, VaultTrusteeChangeCollection } from '@okr/shared-models';

import { applyMembership, readOwner, toVault } from './vault-membership';
import { NOTICE, sendVaultNotice, trusteesOf } from './vault-notify';

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []);
import { nightlyVaultPlan, recoveryTooOld, trusteeChangeNightlyEnd } from './vault.decide';

const CTX = 'vaultWindows';

export interface VaultNightlyResult {
  changed: number;
  expiredHandovers: number;
  expiredRecoveries: number;
  prunedLeavers: number;
  expiredChanges: number;
  cancelledChanges: number;
}

export async function runVaultNightly(today: string, now: Date = new Date()): Promise<VaultNightlyResult> {
  const db = getFirestore();
  let changed = 0;
  let expiredHandovers = 0;
  let prunedLeavers = 0;

  const vaults = await db.collection(VaultCollection).where('ownerKind', '==', 'responsibility').get();
  for (const doc of vaults.docs) {
    try {
      const initial = toVault(doc);
      if (!initial) continue;
      const owner = await readOwner(initial);
      let expired = false;
      let pruned = false;
      let problems: string[] = [];
      const result = await applyMembership(doc.ref, (vault) => {
        const p = nightlyVaultPlan(vault, owner, today);
        expired = p.expired;
        problems = p.problems;
        pruned = !!p.write && p.write.leavers.length < (vault.leavers ?? []).length;
        return p.write;
      });
      if (problems.length > 0) logger.warn(`${CTX}: vault ${doc.id}: ${problems.join('; ')} — treated as not valid`);
      if (!result) continue;
      changed += 1;
      if (pruned) prunedLeavers += 1;
      logger.info(`${CTX}: vault ${doc.id}: ${result.memberPersonKeys.length} member(s), ${result.deleted.length} share(s) deleted${expired ? ', handover expired' : ''}`);
      if (expired) {
        expiredHandovers += 1;
        const tenantId = result.vault.tenants[0] ?? '';
        await sendVaultNotice(await trusteesOf(tenantId), tenantId, NOTICE.handoverExpired, `vault:${doc.id}`, CTX);
      }
    } catch (err) {
      logger.error(`${CTX}: vault ${doc.id} failed`, err);
    }
  }

  let expiredRecoveries = 0;
  const open = await db.collection(VaultRecoveryCollection).where('state', '==', 'open').get();
  for (const doc of open.docs) {
    // the server's create time, not the client's createdAt / expiresAt fields
    const created = doc.createTime?.toMillis() ?? Number.NaN;
    if (!recoveryTooOld(created, now.getTime())) continue;
    try {
      const done = await db.runTransaction(async (tx) => {
        const snap = await tx.get(doc.ref);
        if (snap.get('state') !== 'open') return false;
        tx.update(doc.ref, { state: 'expired' });
        return true;
      });
      if (done) expiredRecoveries += 1;
    } catch (err) {
      logger.error(`${CTX}: recovery ${doc.id} failed`, err);
    }
  }
  const { expiredChanges, cancelledChanges } = await endTrusteeChanges(now);
  logger.info(`${CTX}: ${changed} vault(s) changed, ${prunedLeavers} with old leavers dropped, ${expiredHandovers} handover(s) expired, `
    + `${expiredRecoveries} recovery request(s) expired, ${expiredChanges} trustee change(s) expired, ${cancelledChanges} cancelled`);
  return { changed, expiredHandovers, expiredRecoveries, prunedLeavers, expiredChanges, cancelledChanges };
}

/** §15.2: ends open trustee changes that expired (7 days by the server create time) or whose backup key was replaced. */
async function endTrusteeChanges(now: Date): Promise<{ expiredChanges: number; cancelledChanges: number }> {
  const db = getFirestore();
  let expiredChanges = 0;
  let cancelledChanges = 0;
  const open = await db.collection(VaultTrusteeChangeCollection).where('state', '==', 'open').get();
  for (const doc of open.docs) {
    try {
      const ended = await db.runTransaction(async (tx) => {
        const snap = await tx.get(doc.ref);
        const change = snap.data();
        const tenants = strings(change?.['tenants']);
        const tenantId = tenants.length === 1 ? tenants[0] : '';
        const backup = tenantId ? (await tx.get(db.collection(VaultBackupKeyCollection).doc(tenantId))).data() : undefined;
        const end = change
          ? trusteeChangeNightlyEnd(
            { state: change['state'], oldBackupKeyId: String(change['oldBackupKeyId'] ?? '') },
            snap.createTime?.toMillis() ?? Number.NaN, // the server's create time, not the client-visible fields
            now.getTime(),
            typeof backup?.['backupKeyId'] === 'string' ? backup['backupKeyId'] : undefined,
          )
          : undefined;
        if (!end) return undefined;
        tx.update(doc.ref, { state: end });
        return { end, tenantId, trustees: [...new Set([...strings(backup?.['trusteePersonKeys']), ...strings(change?.['newTrusteePersonKeys'])])] };
      });
      if (!ended) continue;
      logger.info(`${CTX}: trustee change ${doc.id} ${ended.end}`);
      if (ended.end === 'cancelled') {
        cancelledChanges += 1;
        continue;
      }
      expiredChanges += 1;
      await sendVaultNotice(ended.trustees, ended.tenantId, NOTICE.trusteeChangeExpired, `vaultTrusteeChange:${doc.id}`, CTX);
    } catch (err) {
      logger.error(`${CTX}: trustee change ${doc.id} failed`, err);
    }
  }
  return { expiredChanges, cancelledChanges };
}
