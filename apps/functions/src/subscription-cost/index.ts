import { onCall } from 'firebase-functions/v2/https';
import { requireAdmin } from '../business/shared';
import { runGcpCostSync } from './gcp-billing';
import { gcpBillingAccounts } from './gcp-billing-secret';

export { runGcpCostSync, gcpBillingAccounts };

/** Admin button «Google-Kosten jetzt abrufen» (spec 1.198 §6.1): same job as the nightly sync. */
export const syncGcpCostNow = onCall({ region: 'europe-west6', secrets: [gcpBillingAccounts] }, async (request) => {
  await requireAdmin(request, 'syncGcpCostNow');
  return runGcpCostSync(gcpBillingAccounts.value());
});
