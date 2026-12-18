import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { checkAuthentication } from '@okr/shared-util-functions';
import { REGION } from '../business/shared';
import { runGcpCostSync } from './gcp-billing';
import { gcpBillingAccounts } from './gcp-billing-secret';

import { onSecureCall } from '../_shared/secure-call';
export { runGcpCostSync, gcpBillingAccounts };

/**
 * Admin button «Google-Kosten jetzt abrufen» (spec 1.198 §6.1): the nightly job, scoped to the
 * caller's tenant. Role and tenant are read from `users/{uid}` (role claims are never minted).
 */
export const syncGcpCostNow = onSecureCall('syncGcpCostNow',
  { region: REGION, enforceAppCheck: true, timeoutSeconds: 300, secrets: [gcpBillingAccounts] },
  async (request) => {
    checkAuthentication(request, 'syncGcpCostNow');
    const uid = request.auth?.uid ?? '';
    const user = (await getFirestore().collection('users').doc(uid).get()).data();
    if ((user?.['roles'] ?? {})['admin'] !== true) {
      throw new HttpsError('permission-denied', 'syncGcpCostNow requires the admin role.');
    }
    const tenantId = (user?.['tenants'] as string[] | undefined)?.[0];
    if (!tenantId) throw new HttpsError('failed-precondition', 'syncGcpCostNow: the caller has no tenant.');
    return runGcpCostSync(gcpBillingAccounts.value(), tenantId);
  },
);
