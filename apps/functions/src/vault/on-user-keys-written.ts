// apps/functions/src/vault/on-user-keys-written.ts
//
// `userKeys/{personKey}` (spec 1.196 §6.2, §9.1 vaultNotify): when an update replaces the public keys (lost keys,
// new setup), stamp `keysReplacedAt` — clients may not write it — so other members see «neue Schlüssel» before
// they confirm a share, and tell the person by push and mail. The function's own stamp leaves the keys as they
// are, so it does not trigger a second round.
import { logger } from 'firebase-functions/v2';
import { onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { UserKeysCollection } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';

import { NOTICE, sendVaultNotice } from './vault-notify';
import { publicKeysChanged } from './vault.decide';

const CTX = 'onUserKeysWritten';

export const onUserKeysWritten = onDocumentUpdated(
  { document: `${UserKeysCollection}/{personKey}`, region: 'europe-west6' },
  async (event) => {
    const personKey = event.params['personKey'];
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!publicKeysChanged(before, after)) return;
    try {
      await event.data?.after.ref.update({ keysReplacedAt: zurichStoreDateTime() });
      const tenants = after?.['tenants'];
      const tenantId = Array.isArray(tenants) && typeof tenants[0] === 'string' ? tenants[0] : '';
      logger.info(`${CTX}: new public keys for ${personKey}, keysReplacedAt stamped`);
      await sendVaultNotice([personKey], tenantId, NOTICE.newKeys, `userKeys:${personKey}`, CTX);
    } catch (err) {
      logger.error(`${CTX}: ${personKey} failed`, err);
    }
  },
);
