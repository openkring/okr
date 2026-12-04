// apps/functions/src/uhu/shared.ts
//
// «Users help users» (UHU, spec 1.188): the caller gate and the small helpers every UHU callable shares.
// The callables are the only writers of requests (create, accept), the thanks counter, the rating queue and
// moderation; the Admin SDK bypasses the rules, so the checks here ARE the enforcement. Only setUhuModerator
// (operator-only) writes `users`, and only `roles.uhuModerator` (guarded by a spec).

import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import type { CallableRequest } from 'firebase-functions/v2/https';

import { UHU_TENANT } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { UhuHelperModel, UhuRequestModel, type UhuChannel } from '@okr/shared-models';
import { isUhuEnabled } from '@okr/social-uhu-util';

export const REGION = 'europe-west6';

/** Salt of the «already rated» marker id `sha256(requestKey + secret)` (spec §9). Set before the first deploy. */
export const uhuRatingSecret = defineSecret('UHU_RATING_SECRET');

/** The mail provider secrets, as the other mail senders bind them (course/invite-applicants.ts). */
export const MAIL_SECRETS = ['MAILGUN_SMTP_PASSWORD', 'MAILTRAP_APIKEY', 'NETZONE_SMTP_PASSWORD', 'MAILTRAP_TEST_USER', 'MAILTRAP_TEST_PASS'];

export const UHU_CHANNELS: readonly UhuChannel[] = ['chat', 'call', 'email', 'external'];

/** Requests the requester may still act on — counted against the open limits of §7. */
export const UHU_OPEN_STATES = ['requested', 'accepted'] as const;

/** States after which the requester may thank and rate (§9; mirrors getUhuRequestActions). */
export const UHU_FINISHED_STATES = ['done', 'paid', 'closed'] as const;

export interface UhuCaller {
  uid: string;
  personKey: string;
  tenantId: string;
}

/**
 * A UHU moderator (spec 1.188): the operator (`isOperatorUserData`) or a user whose `users` doc carries
 * `roles.uhuModerator === true`. `roles.admin` of a club does NOT imply it. Read from the doc, never from claims.
 */
export function isUhuModeratorUserData(userData: Record<string, unknown> | undefined): boolean {
  if (isOperatorUserData(userData)) return true;
  const roles = userData?.['roles'];
  return typeof roles === 'object' && roles !== null && !Array.isArray(roles) && (roles as Record<string, unknown>)['uhuModerator'] === true;
}

/** A UHU moderator caller: the uid, their linked person ('' when none) and whether they are the operator. */
export interface UhuModeratorCaller {
  uid: string;
  personKey: string;
  isOperator: boolean;
}

/** Authorizes a moderator callable (moderateUhu, reviewUhuEntry): `unauthenticated` / `permission-denied`. Returns the caller. */
export async function checkUhuModeratorCaller(request: Pick<CallableRequest, 'auth'>, fn: string): Promise<UhuModeratorCaller> {
  const uid = requireAuthUid(request);
  const user = (await getFirestore().collection('users').doc(uid).get()).data();
  if (!isUhuModeratorUserData(user)) {
    logger.warn(`${fn}: user ${uid} is not a UHU moderator`);
    throw new HttpsError('permission-denied', 'Nur für die Moderation.');
  }
  return { uid, personKey: typeof user?.['personKey'] === 'string' ? user['personKey'] : '', isOperator: isOperatorUserData(user) };
}

/** Authorizes a moderator callable (moderateUhu): returns the uid. */
export async function checkUhuModerator(request: Pick<CallableRequest, 'auth'>, fn: string): Promise<string> {
  return (await checkUhuModeratorCaller(request, fn)).uid;
}

/** The authenticated uid, or `unauthenticated`. */
export function requireAuthUid(request: { auth?: { uid?: string } }): string {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Not authenticated.');
  return uid;
}

/**
 * The UHU caller from `users/{uid}`: a linked person and a club tenant (`tenants[0]`) that has the `uhu`
 * block on (catalogue semantics: a missing `enabledFeatures` means on). A user whose tenants carry the
 * marker `'uhu'` is refused, like the rules' `uhuCallerFor`.
 */
export async function requireUhuCaller(uid: string): Promise<UhuCaller> {
  const db = getFirestore();
  const user = (await db.collection('users').doc(uid).get()).data();
  if (!user) throw new HttpsError('permission-denied', 'No user profile.');
  const personKey = typeof user['personKey'] === 'string' ? user['personKey'] : '';
  if (!personKey) throw new HttpsError('failed-precondition', 'User profile has no linked person.');
  const tenants = Array.isArray(user['tenants']) ? (user['tenants'] as unknown[]).filter((t): t is string => typeof t === 'string') : [];
  const tenantId = tenants[0] ?? '';
  if (!tenantId || tenants.includes(UHU_TENANT)) throw new HttpsError('permission-denied', 'Not a UHU user.');
  const config = (await db.collection('app-config').doc(tenantId).get()).data();
  const enabled = config?.['enabledFeatures'];
  if (!isUhuEnabled(Array.isArray(enabled) ? (enabled as string[]) : undefined)) {
    throw new HttpsError('permission-denied', 'UHU is not enabled for this club.');
  }
  return { uid, personKey, tenantId };
}

/** A string parameter; `min`/`max` apply to the trimmed / raw length like the Vest suites. */
export function readText(value: unknown, name: string, opts: { min?: number; max: number; required?: boolean }): string {
  if (value === undefined || value === null) {
    if (opts.required || (opts.min ?? 0) > 0) throw new HttpsError('invalid-argument', `${name} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new HttpsError('invalid-argument', `${name} must be a string`);
  if (value.length > opts.max) throw new HttpsError('invalid-argument', `${name} is too long`);
  if (value.trim().length < (opts.min ?? 0)) throw new HttpsError('invalid-argument', `${name} is too short`);
  return value;
}

/** A document key (request, helper, report, rating): non-empty, no path separator. */
export function readKey(value: unknown, name: string): string {
  const key = readText(value, name, { max: 200, required: true }).trim();
  if (!key || key.includes('/')) throw new HttpsError('invalid-argument', `${name} is invalid`);
  return key;
}

/** The request doc (with okey), or `not-found`. */
export function toRequest(key: string, data: Record<string, unknown> | undefined): UhuRequestModel {
  if (!data) throw new HttpsError('not-found', 'Request not found.');
  return Object.assign(new UhuRequestModel(), data, { okey: key });
}

export function toHelper(key: string, data: Record<string, unknown> | undefined): UhuHelperModel {
  if (!data) throw new HttpsError('not-found', 'Helper not found.');
  return Object.assign(new UhuHelperModel(), data, { okey: key });
}

/** The in-app path of a request (the store navigates there after sending). */
export function uhuRequestPath(key: string): string {
  return `/private/uhu/requests/${encodeURIComponent(key)}`;
}

/** The in-app path of a library entry (phase B). */
export function uhuLibraryEntryPath(key: string): string {
  return `/private/uhu/library/${encodeURIComponent(key)}`;
}

/** The club tenant of a person: `tenants[0]` of their `users` doc (read only), '' when there is none. */
export async function tenantOfPerson(personKey: string): Promise<string> {
  if (!personKey) return '';
  const snap = await getFirestore().collection('users').where('personKey', '==', personKey).limit(1).get();
  const tenants = snap.docs[0]?.data()?.['tenants'];
  const tenantId = Array.isArray(tenants) ? tenants[0] : undefined;
  return typeof tenantId === 'string' && tenantId !== UHU_TENANT ? tenantId : '';
}

/** The requester's club: the request's own tenant for 2LS, the stored club if shown, else their `users` doc. */
export async function requesterTenantOf(request: UhuRequestModel): Promise<string> {
  if (request.level === '2ls' && request.tenants[0]) return request.tenants[0];
  return request.requesterTenant || tenantOfPerson(request.requesterPersonKey);
}

/** The helper's club: the request's tenant for 2LS, else their `users` doc (never the helper-written homeTenant). */
export async function helperTenantOf(request: UhuRequestModel): Promise<string> {
  if (request.level === '2ls' && request.tenants[0]) return request.tenants[0];
  return tenantOfPerson(request.helperPersonKey);
}

/** Never throws: a push or mail is an extra, it must not fail a committed write. */
export async function bestEffort(context: string, what: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.warn(`${context}: ${what} failed`, err);
  }
}
