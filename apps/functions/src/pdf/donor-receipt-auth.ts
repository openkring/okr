// apps/functions/src/pdf/donor-receipt-auth.ts
// Pure checks of getDonorReceipt (unit-tested without Firestore).
import { HttpsError } from 'firebase-functions/v2/https';

import { BOOKING_ACTIONS, GenerateDocumentAction } from '@okr/finance-booking-util';

/** The receipt action named by the client; only a known generateDocument action is accepted. */
export function resolveReceiptAction(actionId: string): GenerateDocumentAction {
  const action = typeof actionId === 'string'
    ? BOOKING_ACTIONS.find((a) => a.id === actionId)
    : undefined;
  if (!action || action.type !== 'generateDocument') {
    throw new HttpsError('invalid-argument', 'Unknown receipt action');
  }
  return action;
}

/** The books (accounting-configs/{id}.tenants) must be shared with the caller's tenant. */
export function assertBooksShared(configTenants: string[] | undefined, tenantId: string): void {
  if (!tenantId || !Array.isArray(configTenants) || !configTenants.includes(tenantId)) {
    throw new HttpsError('permission-denied', 'These books are not shared with your tenant');
  }
}
