// apps/functions/src/file-sync/login-code.ts
//
// Connecting a Mac to the file sync (spec 1.190 §5.3). Firebase Auth enforces App Check on every
// sign-in, so the Mac program cannot sign in by itself:
// - createFileSyncLoginCode: the person, signed in to the app (App Check enforced), gets a one-time
//   code, valid 10 minutes. Only its SHA-256 is stored (server-only collection, default deny).
// - redeemFileSyncLoginCode: the Mac program (no App Check, no auth) trades the code for a custom
//   token, an App Check token of the «file-sync» Web App and the email. The code is gone afterwards,
//   whatever the outcome, except for a blocked sign-in (security/sign-in-block.ts): that keeps the code, so that it still works
//   once the operator has allowed the country. Wrong codes are limited per client IP (/64) and per tenant (`_rateLimits`); past a
//   limit the redeem is refused with `resource-exhausted` before the code is read.

import { getAppCheck } from 'firebase-admin/app-check';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';

import {
  CODE_TTL_MILLIS, CODE_WINDOW_MILLIS, codeId, decideCreate, decideRedeem, generateCode, isRedeemBurst, keepsRedeemReservation,
  LOGIN_APP_CHECK_TTL_MILLIS, LOGIN_CODE_COLLECTION, normalizeCode, REDEEM_LIMIT_PER_IP, REDEEM_LIMIT_PER_TENANT, redeemIpKey, type LoginCodeDoc, type UserDoc,
} from './login-code.logic';
import { trustedClientIp } from '../forms/client-ip';
import { checkRateLimit, refundRateLimit } from '../publicApi/rateLimit';
import { isSignInBlocked } from '../security/sign-in-block';
import { FILE_SYNC_APP_ID } from './mint-app-check-token';

import { onSecureCall } from '../_shared/secure-call';
const rateDocPath = (uid: string) => `rate-limits/fileSyncLoginCode_${uid}`;

export interface CreateLoginCodeResult { code: string; expiresAt: number }

export const createFileSyncLoginCode = onSecureCall('createFileSyncLoginCode',
  { region: 'europe-west6', enforceAppCheck: true, cors: true },
  async (request): Promise<CreateLoginCodeResult> => {
    const uid = request.auth?.uid;
    const tenantId = (request.data as { tenantId?: unknown } | undefined)?.tenantId;
    const db = getFirestore();
    const userSnap = uid ? await db.doc(`users/${uid}`).get() : undefined;
    const userDoc = userSnap?.exists ? (userSnap.data() as UserDoc) : undefined;

    const pre = decideCreate({ uid, tenantId, userDoc, codesLastHour: 0 });
    if (!pre.ok) throw new HttpsError(pre.code, pre.code);

    const code = generateCode();
    const now = Date.now();
    const doc: LoginCodeDoc = { uid: uid as string, tenantId: pre.tenantId, createdAt: now, expiresAt: now + CODE_TTL_MILLIS };
    await db.runTransaction(async (tx) => {
      const rateRef = db.doc(rateDocPath(uid as string));
      const snap = await tx.get(rateRef);
      const state = snap.exists ? (snap.data() as { windowStart: number; count: number }) : undefined;
      const fresh = !state || now - state.windowStart >= CODE_WINDOW_MILLIS;
      const count = fresh ? 0 : state.count;
      const decision = decideCreate({ uid, tenantId, userDoc, codesLastHour: count });
      if (!decision.ok) throw new HttpsError(decision.code, decision.code);
      tx.set(rateRef, { windowStart: fresh ? now : state.windowStart, count: count + 1 });
      tx.set(db.doc(`${LOGIN_CODE_COLLECTION}/${codeId(normalizeCode(code) as string)}`), doc);
    });
    logger.info('createFileSyncLoginCode', { uid, tenantId: pre.tenantId });
    return { code, expiresAt: doc.expiresAt };
  },
);

export interface RedeemLoginCodeResult {
  customToken: string;
  appCheckToken: string;
  appCheckExpireTimeMillis: number;
  email: string;
}

export const redeemFileSyncLoginCode = onSecureCall('redeemFileSyncLoginCode',
  // No App Check and no auth: the caller is the Mac program that has neither yet. The code is the proof.
  { region: 'europe-west6', enforceAppCheck: false, cors: false },
  async (request): Promise<RedeemLoginCodeResult> => {
    const data = request.data as { code?: unknown; tenantId?: unknown } | undefined;
    const normalized = normalizeCode(data?.code);
    // a malformed request never burns a valid code: everything checkable without the code comes first
    if (!normalized || typeof data?.tenantId !== 'string' || data.tenantId === '') throw new HttpsError('invalid-argument', 'invalid-argument');
    const clientIp = trustedClientIp(request.rawRequest.headers['x-forwarded-for'], request.rawRequest.socket?.remoteAddress);
    const ip = redeemIpKey(clientIp);
    const tenantId = data.tenantId;
    // reserve before the code is read: a refused redeem never burns a valid code
    await reserveRedeem(ip, tenantId);
    let outcome: Parameters<typeof keepsRedeemReservation>[0] = 'unavailable';
    try {
      const result = await redeem(normalized, tenantId, clientIp, String(request.rawRequest.headers['user-agent'] ?? ''));
      outcome = 'ok';
      return result;
    } catch (error) {
      outcome = error instanceof HttpsError ? (error.code as typeof outcome) : 'unavailable';
      throw error;
    } finally {
      if (!keepsRedeemReservation(outcome)) await refundRedeem(ip, tenantId);
    }
  },
);

/** Reserves one slot per IP, then one for the tenant; throws `resource-exhausted` / `unavailable` when refused. */
async function reserveRedeem(ip: string, tenantId: string): Promise<void> {
  const perIp = await checkRateLimit(REDEEM_LIMIT_PER_IP.bucket, ip, REDEEM_LIMIT_PER_IP);
  if (perIp.unavailable) throw new HttpsError('unavailable', 'unavailable');
  if (!perIp.allowed) {
    logger.warn('redeemFileSyncLoginCode throttled', { scope: 'ip' });
    throw new HttpsError('resource-exhausted', 'resource-exhausted');
  }
  const perTenant = await checkRateLimit(REDEEM_LIMIT_PER_TENANT.bucket, tenantId, REDEEM_LIMIT_PER_TENANT);
  if (!perTenant.allowed) {
    await refundRateLimit(REDEEM_LIMIT_PER_IP.bucket, ip);
    if (perTenant.unavailable) throw new HttpsError('unavailable', 'unavailable');
    logger.warn('redeemFileSyncLoginCode throttled', { scope: 'tenant', tenantId });
    throw new HttpsError('resource-exhausted', 'resource-exhausted');
  }
  // one alertable error per burst: the reservation that took the tenant's last slot
  if (isRedeemBurst(perTenant)) logger.error('redeemFileSyncLoginCode burst', { tenantId, limit: REDEEM_LIMIT_PER_TENANT.limit, windowMinutes: REDEEM_LIMIT_PER_TENANT.windowMs / 60_000 });
}

/** Gives the reserved slots back: the outcome was not a guess. */
async function refundRedeem(ip: string, tenantId: string): Promise<void> {
  await Promise.all([refundRateLimit(REDEEM_LIMIT_PER_IP.bucket, ip), refundRateLimit(REDEEM_LIMIT_PER_TENANT.bucket, tenantId)]);
}

/** Is the sign-in with this code blocked? Only asked when the code would be accepted; reads, changes nothing. */
async function isCodeBlocked(ref: DocumentReference, tenantId: string, ip: string, userAgent: string): Promise<boolean> {
  const stored = (await ref.get()).data() as LoginCodeDoc | undefined;
  if (!stored) return false;
  const user = (await getFirestore().doc(`users/${stored.uid}`).get()).data();
  if (!decideRedeem({ stored, tenantId, now: Date.now(), userDoc: user as UserDoc | undefined }).ok) return false;
  return isSignInBlocked({ uid: stored.uid, ip, userAgent, method: 'fileSync', user });
}

/** The redeem proper, once the slots are reserved. */
async function redeem(normalized: string, tenantId: string, ip: string, userAgent: string): Promise<RedeemLoginCodeResult> {
  const db = getFirestore();
  const ref = db.doc(`${LOGIN_CODE_COLLECTION}/${codeId(normalized)}`);

  if (await isCodeBlocked(ref, tenantId, ip, userAgent)) {
    logger.warn('redeemFileSyncLoginCode refused', { reason: 'permission-denied' });
    throw new HttpsError('permission-denied', 'permission-denied');
  }

  // single use: the code is deleted in the same transaction that reads it, whatever comes next
  const stored = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return undefined;
    tx.delete(ref);
    return snap.data() as LoginCodeDoc;
  });

  const userSnap = stored ? await db.doc(`users/${stored.uid}`).get() : undefined;
  const userDoc = userSnap?.exists ? (userSnap.data() as UserDoc) : undefined;
  let authUser: Awaited<ReturnType<ReturnType<typeof getAuth>['getUser']>> | undefined;
  if (stored && userDoc) {
    try {
      authUser = await getAuth().getUser(stored.uid);
    } catch (error) {
      // only a missing account means «not allowed»; anything else is an outage, not a verdict
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw new HttpsError('unavailable', 'unavailable');
    }
  }
  const decision = decideRedeem({ stored, tenantId, now: Date.now(), userDoc, authDisabled: authUser ? authUser.disabled : true });
  if (!decision.ok) {
    logger.warn('redeemFileSyncLoginCode refused', { reason: decision.code });
    throw new HttpsError(decision.code, decision.code);
  }

  // the Mac keys its Keychain entry by email: an account without one cannot be connected
  if (!authUser?.email) throw new HttpsError('failed-precondition', 'failed-precondition');
  const customToken = await getAuth().createCustomToken(decision.uid);
  const { token, ttlMillis } = await getAppCheck().createToken(FILE_SYNC_APP_ID, { ttlMillis: LOGIN_APP_CHECK_TTL_MILLIS });
  logger.info('redeemFileSyncLoginCode', { uid: decision.uid, tenantId: stored?.tenantId });
  return { customToken, appCheckToken: token, appCheckExpireTimeMillis: Date.now() + ttlMillis, email: authUser.email };
}

