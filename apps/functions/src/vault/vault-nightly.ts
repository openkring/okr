// apps/functions/src/vault/vault-nightly.ts
//
// The nightly vault job (`vaultWindows` in NIGHTLY_JOBS, 03:15 Zurich; spec 1.196 §9.1 vaultDelegateWindow):
// 1. ends handover windows past their last day (share deleted, needsRotation, trustees told: recovery needed),
// 2. opens and closes delegate and office access by today's validity dates,
// 3. expires recovery requests older than 7 days (onVaultRecoveryWritten then tells everyone).
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { VaultCollection, VaultRecoveryCollection } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';

import { applyMembership, readOwner, toVault } from './vault-membership';
import { NOTICE, sendVaultNotice, trusteesOf } from './vault-notify';
import { nightlyVaultPlan, recoveryTooOld } from './vault.decide';

const CTX = 'vaultWindows';

export async function runVaultNightly(today: string, now: Date = new Date()): Promise<{ changed: number; expiredHandovers: number; expiredRecoveries: number }> {
  const db = getFirestore();
  let changed = 0;
  let expiredHandovers = 0;

  const vaults = await db.collection(VaultCollection).where('ownerKind', '==', 'responsibility').get();
  for (const doc of vaults.docs) {
    try {
      const initial = toVault(doc);
      if (!initial) continue;
      const owner = await readOwner(initial);
      let expired = false;
      let problems: string[] = [];
      const result = await applyMembership(doc.ref, (vault) => {
        const p = nightlyVaultPlan(vault, owner, today);
        expired = p.expired;
        problems = p.problems;
        return p.write;
      });
      if (problems.length > 0) logger.warn(`${CTX}: vault ${doc.id}: ${problems.join('; ')} — treated as not valid`);
      if (!result) continue;
      changed += 1;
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
        tx.update(doc.ref, { state: 'expired', closedAt: zurichStoreDateTime(now) });
        return true;
      });
      if (done) expiredRecoveries += 1;
    } catch (err) {
      logger.error(`${CTX}: recovery ${doc.id} failed`, err);
    }
  }
  logger.info(`${CTX}: ${changed} vault(s) changed, ${expiredHandovers} handover(s) expired, ${expiredRecoveries} recovery request(s) expired`);
  return { changed, expiredHandovers, expiredRecoveries };
}
