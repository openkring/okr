// apps/functions/src/credit/credit-callables.ts
//
// Callables of the prepaid credit (plan 1.149 Task 9): the quote a sender shows before sending, a top-up invoice
// an admin pays now (card / TWINT / PayPal on the pay page, or by QR bill), and the auto top-up settings.
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { CreditAccountCollection, SubscriptionCollection } from '@okr/shared-models';
import type { TransactionQuote } from '@okr/business-metering-util';
import { checkAppCheckToken, checkAuthentication, checkRoles, getCallerTenantId } from '@okr/shared-util-functions';

import { appOriginOf, assertCallerIsAdmin, ensureSubscription } from '../collection/payment-method';
import { quoteOrRefuse } from './credit-api';
import { topUpAmountRefusal } from './auto-topup.logic';
import { topUpDeliveryOf } from './credit.logic';
import { issueTopUpInvoice } from './topup.core';
import { billingRecipient } from '../billing/billing-mail';
import { INVOICE_MAIL_SECRETS, sendInvoiceMail } from '../invoice/send-invoice-email.core';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';

/**
 * Who may see the quote and the balance: the roles that send mailings (privileged, contentAdmin — as for the
 * e-mail preview) and the treasurer; admin always passes checkRoles. Members without these roles do not send.
 */
export const QUOTE_ROLES = ['privileged', 'contentAdmin', 'treasurer'];

/** Price of a send and whether the tenant's credit covers it. */
export const quoteCredit = onSecureCall('quoteCredit',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<{ product?: unknown; units?: unknown; pages?: unknown }>): Promise<TransactionQuote & { balance: number; sufficient: boolean }> => {
    const CF_NAME = 'quoteCredit';
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    await checkRoles(request as never, CF_NAME, QUOTE_ROLES);
    const tenantId = await getCallerTenantId(request as never, CF_NAME);
    const quote = quoteOrRefuse(request.data?.product, request.data?.units, request.data?.pages);
    const account = (await getFirestore().collection(CreditAccountCollection).doc(tenantId).get()).data();
    const balance = Number(account?.['balance'] ?? 0);
    return { ...quote, balance, sufficient: balance >= quote.total };
  },
);

/** The text above the invoice PDF of a top-up paid by QR bill: the credit follows the payment. */
export const TOPUP_QR_MAIL_HTML = '<p>Im Anhang findest du die Rechnung mit dem QR-Einzahlungsschein. '
  + 'Sobald deine Zahlung bei uns eingegangen ist, laden wir dein Guthaben auf. '
  + 'Du kannst die Rechnung auch online bezahlen: {payLink}</p>';

/**
 * A top-up invoice of `amount` Rappen to the caller's tenant. Renders the PDF: issueInvoice's runtime options.
 * `delivery: 'qr'` also mails the invoice PDF (QR slip) to the billing e-mail; `mailed` says whether that worked
 * (the invoice stays issued and listed either way).
 */
export const createTopUpInvoice = onSecureCall('createTopUpInvoice',
  { region: REGION, enforceAppCheck: true, cors: true, memory: '1GiB', timeoutSeconds: 120, concurrency: 1, maxInstances: 10, secrets: INVOICE_MAIL_SECRETS },
  async (request: CallableRequest<{ amount?: unknown; delivery?: unknown }>): Promise<{ invoiceKey: string; payUrl: string; mailed: boolean }> => {
    const CF_NAME = 'createTopUpInvoice';
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    const db = getFirestore();
    await assertCallerIsAdmin(db, request, CF_NAME);
    const tenantId = await getCallerTenantId(request as never, CF_NAME);
    const amount = request.data?.amount;
    const refusal = topUpAmountRefusal(amount);
    if (refusal) throw new HttpsError('invalid-argument', refusal);
    const delivery = topUpDeliveryOf(request.data?.delivery);

    const okey = `topup-${tenantId}-${db.collection('invoices').doc().id}`;
    const { invoiceKey, operatorTenantId } = await issueTopUpInvoice(db, { tenantId, amount: amount as number, okey, actor: request.auth?.uid ?? '' });
    const payUrl = `${await appOriginOf(db, tenantId)}/pay/${invoiceKey}`;
    logger.info(`${CF_NAME}: top-up invoice ${invoiceKey} for tenant ${tenantId} (${String(amount)} Rappen, ${delivery})`);
    const mailed = delivery === 'qr' ? await mailTopUpInvoice(db, { tenantId, operatorTenantId, invoiceKey, payUrl }) : false;
    return { invoiceKey, payUrl, mailed };
  },
);

/** Mails the issued top-up invoice to the tenant's billing e-mail (else its first admin). false when it could not. */
async function mailTopUpInvoice(
  db: ReturnType<typeof getFirestore>, input: { tenantId: string; operatorTenantId: string; invoiceKey: string; payUrl: string },
): Promise<boolean> {
  const CF_NAME = 'createTopUpInvoice';
  try {
    const to = await billingRecipient(db, input.tenantId);
    if (!to) {
      logger.warn(`${CF_NAME}: tenant ${input.tenantId} has no billing or admin e-mail, ${input.invoiceKey} not mailed`);
      return false;
    }
    const invoice = (await db.collection('invoices').doc(input.invoiceKey).get()).data() ?? {};
    const href = input.payUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const extraHtml = TOPUP_QR_MAIL_HTML.replace('{payLink}', () => `<a href="${href}">${href}</a>`);
    await sendInvoiceMail(db, input.operatorTenantId,
      { invoiceKey: input.invoiceKey, documentKey: String(invoice['documentKey'] ?? '') }, { uid: 'system', to: [to], extraHtml });
    return true;
  } catch (e) {
    logger.error(`${CF_NAME}: ${input.invoiceKey} could not be mailed`, { detail: String((e as Error)?.message ?? e).slice(0, 300) });
    return false;
  }
}

/** Auto top-up: when a send takes the credit below `threshold`, `amount` is charged to the saved payment method. */
export const setAutoTopUp = onSecureCall('setAutoTopUp',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<{ enabled?: unknown; threshold?: unknown; amount?: unknown }>): Promise<{ ok: true }> => {
    const CF_NAME = 'setAutoTopUp';
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    const db = getFirestore();
    await assertCallerIsAdmin(db, request, CF_NAME);
    const tenantId = await getCallerTenantId(request as never, CF_NAME);
    const { enabled, threshold, amount } = request.data ?? {};
    if (typeof enabled !== 'boolean') throw new HttpsError('invalid-argument', 'enabled must be true or false');
    if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 0) {
      throw new HttpsError('invalid-argument', 'threshold must be a whole number of Rappen, 0 or more');
    }
    // Switched off, the amount may stay empty (0); switched on, it is a valid top-up.
    const refusal = enabled || amount !== 0 ? topUpAmountRefusal(amount) : '';
    if (refusal) throw new HttpsError('invalid-argument', refusal);

    const sub = await ensureSubscription(db, tenantId);
    if (enabled && !(sub['paymentMethod'] as { stripePaymentMethodId?: string } | null | undefined)?.stripePaymentMethodId) {
      throw new HttpsError('failed-precondition', 'Auto top-up needs a saved payment method.', { reason: 'no-payment-method' });
    }
    await db.collection(SubscriptionCollection).doc(tenantId).update({ autoTopUp: { enabled, threshold, amount: amount as number } });
    logger.info(`${CF_NAME}: tenant ${tenantId} auto top-up ${enabled ? 'on' : 'off'} (threshold ${threshold}, amount ${String(amount)})`);
    return { ok: true };
  },
);
