// apps/functions/src/pdf/resolve-admin.ts
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

import { BOOKING_ACTIONS } from '@okr/finance-booking-util';
import { UserCollection } from '@okr/shared-models';

/**
 * Whether the caller counts as an admin for document generation — allowed to use raw-HTML
 * mode and rate-limited on the generous schedule.
 *
 * Pure so it can be unit-tested; `resolveIsAdmin` does the Firestore read around it.
 */
export function hasAdminRole(
  claims: Record<string, unknown> | undefined,
  roles: Record<string, unknown> | undefined
): boolean {
  return (
    claims?.['admin'] === true ||
    claims?.['contentAdmin'] === true ||
    roles?.['admin'] === true ||
    roles?.['contentAdmin'] === true
  );
}

/**
 * Resolves the caller's admin status from the auth token, falling back to `users/{uid}.roles`.
 *
 * The fallback is the load-bearing half: nothing in this project ever calls
 * `setCustomUserClaims`, so roles live **only** on the Firestore user doc (same as
 * `runPrivacyAudit`). Reading claims alone made `isAdmin` permanently false, and every
 * raw-HTML export — the Bearbeitungsverzeichnis and the privacy-audit report — died with
 * `permission-denied`, which the callable protocol surfaces to the browser as HTTP 403.
 * The claim check stays as a free fast path should claims ever be introduced.
 */
export async function resolveIsAdmin(
  uid: string,
  claims: Record<string, unknown> | undefined
): Promise<boolean> {
  if (hasAdminRole(claims, undefined)) return true;
  const snap = await getFirestore().collection(UserCollection).doc(uid).get();
  return hasAdminRole(claims, snap.data()?.['roles'] as Record<string, unknown> | undefined);
}

/** Reads `users/{uid}.roles` (claims are never minted in this project). */
export async function resolveRoles(uid: string): Promise<Record<string, unknown> | undefined> {
  const snap = await getFirestore().collection(UserCollection).doc(uid).get();
  return snap.data()?.['roles'] as Record<string, unknown> | undefined;
}

/** Mirrors `isLedgerReader()` in firestore.rules: treasurer, admin, privileged, auditor. */
export function isLedgerReaderRoles(roles: Record<string, unknown> | undefined): boolean {
  return (
    roles?.['treasurer'] === true ||
    roles?.['admin'] === true ||
    roles?.['privileged'] === true ||
    roles?.['auditor'] === true
  );
}

/** Whether `templateId` is the template of a receipt (`generateDocument`) booking action. */
/**
 * A template id is one Firestore document id. Firestore drops empty path segments, so
 * `'gss-spendenbestaetigung/'` would load the receipt template while slipping past an exact-match
 * check; only plain ids (letters, digits, `-`, `_`) are accepted (spec 1.210).
 */
const TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function assertValidTemplateId(templateId: unknown): void {
  if (templateId === undefined || templateId === null || templateId === '') return;
  if (typeof templateId !== 'string' || !TEMPLATE_ID_PATTERN.test(templateId)) {
    throw new HttpsError('invalid-argument', 'Invalid templateId');
  }
}

export function isReceiptTemplate(templateId: string): boolean {
  return receiptBooksOf(templateId).length > 0;
}

/** The books of every receipt action that renders this template (empty: not a receipt template). */
export function receiptBooksOf(templateId: string): string[] {
  return BOOKING_ACTIONS
    .filter((a) => a.type === 'generateDocument' && a.templateId === templateId)
    .map((a) => a.trigger.accountingTenantId);
}

/**
 * generateDocument gate: a receipt template renders caller-supplied amounts, so only ledger readers
 * may use it (members go through getDonorReceipt). Other templates pass.
 */
export function assertReceiptTemplateAllowed(templateId: string | undefined, roles: Record<string, unknown> | undefined): void {
  if (templateId && isReceiptTemplate(templateId) && !isLedgerReaderRoles(roles)) {
    throw new HttpsError('permission-denied', 'Receipt templates are reserved for the books');
  }
}
