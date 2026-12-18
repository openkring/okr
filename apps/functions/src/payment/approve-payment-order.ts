import { HttpsError, CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import * as admin from 'firebase-admin';
import { BankProfileCollection, PaymentCollection, PaymentOrderCollection } from '@okr/shared-models';
import { approveBlocker, normalizeIban, validateIban } from '@okr/finance-payment-util';
import { checkAppCheckToken, checkAuthentication, checkRoles, getCallerTenantId } from '@okr/shared-util-functions';
import { callerOriginOf } from '../security/credential-change';
import { recordPaymentRelease } from '../security/payment-check';

import { onSecureCall } from '../_shared/secure-call';
const CF = 'approvePaymentOrder';

/**
 * The only way a payment order becomes `approved` (spec 1.80 §5.4) — the rules forbid it from the
 * client. Checks readiness via approveBlocker; four-eyes is given in e-banking (spec 1.80 §5.5). The approver
 * key is the caller's users/{uid} okey, which is what PaymentStore writes into createdBy.
 */
export const approvePaymentOrder = onSecureCall('approvePaymentOrder',
  { region: 'europe-west6', enforceAppCheck: true },
  async (request: CallableRequest<{ paymentOrderKey: string }>): Promise<{ ok: true }> => {
    checkAppCheckToken(request, CF);
    checkAuthentication(request, CF);
    await checkRoles(request, CF, ['treasurer']);
    const tenantId = await getCallerTenantId(request, CF);
    const key = request.data?.paymentOrderKey;
    if (!key) throw new HttpsError('invalid-argument', 'paymentOrderKey required');

    const db = admin.firestore();
    const orderRef = db.collection(PaymentOrderCollection).doc(key);
    const approverKey = request.auth!.uid;
    // the books and recipient IBANs of the last (committed) attempt, for the payment fraud check
    let books = '';
    let ibans: string[] = [];
    await db.runTransaction(async (tx) => {
      const orderSnap = await tx.get(orderRef);
      const order = orderSnap.data();
      if (!order || !((order['tenants'] as string[] | undefined) ?? []).includes(tenantId)) {
        throw new HttpsError('not-found', `Payment order ${key} not found`);
      }
      const payments = await tx.get(db.collection(PaymentCollection)
        .where('paymentOrderKey', '==', key).where('tenants', 'array-contains', tenantId));
      const blocker = approveBlocker(order, payments.docs.map(d => d.data()));
      if (blocker) throw new HttpsError('failed-precondition', blocker);
      // generatePain001 needs the debtor IBAN; refuse now rather than strand an approved order.
      const profile = await tx.get(db.collection(BankProfileCollection)
        .where('accountKey', '==', order['debitAccountKey']).where('tenants', 'array-contains', tenantId).limit(1));
      const debtorIban = normalizeIban((profile.docs[0]?.data()['iban'] as string | undefined) ?? '');
      if (!debtorIban || !validateIban(debtorIban)) throw new HttpsError('failed-precondition', 'no-debtor-iban');
      // ---- writes ----
      tx.update(orderRef, { status: 'approved', approvedBy: approverKey });
      payments.docs.forEach(d => tx.update(d.ref, { status: 'approved' }));
      books = (order['accountingTenantId'] as string | undefined) ?? '';
      ibans = payments.docs.map(d => (d.data()['recipientIban'] as string | undefined) ?? '');
    });
    logger.info(`${CF}: order ${key} approved by ${approverKey} (tenant=${tenantId})`);
    // spec 1.228 F1/F2: awaited, bounded, never throws, never changes the answer
    await recordPaymentRelease({
      uid: approverKey, tenantId, books, orderKey: key, ibans, ...callerOriginOf(request), functionName: CF,
    }).catch(() => undefined);
    return { ok: true };
  },
);
