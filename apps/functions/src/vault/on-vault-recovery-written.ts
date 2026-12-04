// apps/functions/src/vault/on-vault-recovery-written.ts
//
// `vaultRecoveries/{requestKey}` (spec 1.196 §7.2 step 2 and 5, §9.1 vaultNotify): when a request is created and
// when it is closed (done, expired, cancelled), the tenant's trustees and the vault's members are told — fixed
// copy only, never the vault's name. The requester is not told about their own create, done or cancel.
import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import { VaultCollection, VaultRecoveryCollection } from '@okr/shared-models';

import { NOTICE, sendVaultNotice, trusteesOf, type VaultNotice } from './vault-notify';
import { recoveryClosed, recoveryRecipients } from './vault.decide';

const CTX = 'onVaultRecoveryWritten';

const CLOSE_NOTICE: Record<string, VaultNotice> = {
  done: NOTICE.recoveryDone,
  expired: NOTICE.recoveryExpired,
  cancelled: NOTICE.recoveryCancelled,
};

export const onVaultRecoveryWritten = onDocumentWritten(
  { document: `${VaultRecoveryCollection}/{requestKey}`, region: 'europe-west6' },
  async (event) => {
    const requestKey = event.params['requestKey'];
    const before = event.data?.before.exists ? event.data.before.data() : undefined;
    const after = event.data?.after.exists ? event.data.after.data() : undefined;
    const created = !before && !!after;
    const closed = recoveryClosed(before, after);
    if (!after || (!created && !closed)) return;
    try {
      const tenants = after['tenants'];
      const tenantId = Array.isArray(tenants) && typeof tenants[0] === 'string' ? tenants[0] : '';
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
  },
);
