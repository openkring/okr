// apps/functions/src/vault/on-vault-recovery-written.ts
//
// `vaultRecoveries/{requestKey}` (spec 1.196 §7.2 step 2 and 5, §9.1 vaultNotify, §15.5):
// - every write of an `open` request with an approval the server has not checked yet: the approvals are judged in a
//   transaction. Where a tick is needed (personal vault, or a requester with new keys), an approval without the
//   in-person tick or with a fingerprint other than the requester's is removed and its trustee is told; every other
//   one is stamped with `checkedAt`. Only stamped approvals count for the renewal (§15.3).
// - when a request is created and when it is closed (done, expired, cancelled), the tenant's trustees and the
//   vault's members are told — fixed copy only, never the vault's name. The requester is not told about their own
//   create, done or cancel.
import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import { UserKeysCollection, UserKeysModel, VaultCollection, VaultRecoveryCollection, type RecoveryApproval } from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { approvalNeedsTick, fingerprint } from '@okr/security-vault-util';

import { NOTICE, sendVaultNotice, trusteesOf, type VaultNotice } from './vault-notify';
import { checkApprovals, hasUncheckedApproval, recoveryClosed, recoveryRecipients, type RefusedApproval } from './vault.decide';

const CTX = 'onVaultRecoveryWritten';

const CLOSE_NOTICE: Record<string, VaultNotice> = {
  done: NOTICE.recoveryDone,
  expired: NOTICE.recoveryExpired,
  cancelled: NOTICE.recoveryCancelled,
};

interface WrittenEvent {
  params: Record<string, string>;
  data?: {
    before: { exists: boolean; data: () => Record<string, unknown> | undefined };
    after: { exists: boolean; data: () => Record<string, unknown> | undefined };
  };
}

const tenantOf = (d: Record<string, unknown>): string => {
  const tenants = d['tenants'];
  return Array.isArray(tenants) && typeof tenants[0] === 'string' ? tenants[0] : '';
};

/** The requester's safety number, '' when their keys are missing or broken (then no fingerprint matches). */
async function requesterFingerprint(personKey: string, keys: UserKeysModel | undefined): Promise<string> {
  if (!keys) return '';
  try {
    return await fingerprint(personKey, keys.identityPublicKey, keys.signingPublicKey);
  } catch {
    return '';
  }
}

/**
 * §15.5: judges the unchecked approvals of an open request in one transaction (request, vault `ownerKind` and the
 * requester's `userKeys` re-read inside it) and writes `approvals` when anything was judged. Returns the refused.
 */
async function checkRecoveryApprovals(requestKey: string): Promise<{ tenantId: string; refused: RefusedApproval[] }> {
  const db = getFirestore();
  const ref = db.collection(VaultRecoveryCollection).doc(requestKey);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const r = snap.data();
    if (!r || r['state'] !== 'open' || !hasUncheckedApproval(r['approvals'])) return { tenantId: '', refused: [] };
    const vaultKey = String(r['vaultKey'] ?? '');
    const vault = vaultKey ? (await tx.get(db.collection(VaultCollection).doc(vaultKey))).data() : undefined;
    const requestedBy = String(r['requestedBy'] ?? '');
    const keysSnap = requestedBy ? await tx.get(db.collection(UserKeysCollection).doc(requestedBy)) : undefined;
    const requesterKeys = keysSnap?.exists ? Object.assign(new UserKeysModel(tenantOf(r)), keysSnap.data(), { okey: keysSnap.id }) : undefined;
    const createdAt = snap.createTime ? zurichStoreDateTime(snap.createTime.toDate()) : '';
    const needsTick = approvalNeedsTick({
      // fail closed: a vault that cannot be read is judged like a personal one (tick needed)
      ownerKind: vault?.['ownerKind'] === 'responsibility' ? 'responsibility' : 'person',
      requesterKeys,
      requestCreatedAt: createdAt,
      today: zurichStoreDate(),
    });
    const result = checkApprovals({
      approvals: (Array.isArray(r['approvals']) ? r['approvals'] : []) as RecoveryApproval[],
      needsTick,
      requesterFingerprint: needsTick ? await requesterFingerprint(requestedBy, requesterKeys) : '',
      now: zurichStoreDateTime(),
    });
    if (result.changed) tx.update(ref, { approvals: result.approvals });
    return { tenantId: tenantOf(r), refused: result.refused };
  });
}

export async function handleVaultRecoveryWritten(event: WrittenEvent): Promise<void> {
  const requestKey = event.params['requestKey'];
  const before = event.data?.before.exists ? event.data.before.data() : undefined;
  const after = event.data?.after.exists ? event.data.after.data() : undefined;
  if (!after) return;

  if (after['state'] === 'open' && hasUncheckedApproval(after['approvals'])) {
    try {
      const { tenantId, refused } = await checkRecoveryApprovals(requestKey);
      if (refused.length > 0) {
        logger.info(`${CTX}: ${requestKey}: ${refused.length} approval(s) refused (${refused.map((x) => x.reason).join(', ')})`);
        await sendVaultNotice(refused.map((x) => x.trusteePersonKey), tenantId, NOTICE.approvalRefused, `vaultRecovery:${requestKey}`, CTX);
      }
    } catch (err) {
      logger.error(`${CTX}: ${requestKey} approval check failed`, err);
    }
  }

  const created = !before;
  const closed = recoveryClosed(before, after);
  if (!created && !closed) return;
  try {
    const tenantId = tenantOf(after);
    const vaultKey = String(after['vaultKey'] ?? '');
    const vault = vaultKey ? (await getFirestore().collection(VaultCollection).doc(vaultKey).get()).data() : undefined;
    const members = Array.isArray(vault?.['memberPersonKeys']) ? (vault['memberPersonKeys'] as string[]) : [];
    const state = String(after['state'] ?? '');
    const notice = created ? NOTICE.recoveryRequested : CLOSE_NOTICE[state];
    if (!notice) return;
    const recipients = recoveryRecipients({
      trustees: await trusteesOf(tenantId),
      members,
      requestedBy: String(after['requestedBy'] ?? ''),
      state: created ? 'open' : state,
    });
    await sendVaultNotice(recipients, tenantId, notice, `vaultRecovery:${requestKey}`, CTX);
  } catch (err) {
    logger.error(`${CTX}: ${requestKey} failed`, err);
  }
}

export const onVaultRecoveryWritten = onDocumentWritten(
  { document: `${VaultRecoveryCollection}/{requestKey}`, region: 'europe-west6' },
  (event) => handleVaultRecoveryWritten(event as unknown as WrittenEvent),
);
