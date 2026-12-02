// apps/functions/src/file-sync/login-code.ts
//
// Connecting a Mac to the file sync (spec 1.190 §5.3). Firebase Auth enforces App Check on every
// sign-in, so the Mac program cannot sign in by itself:
// - createFileSyncLoginCode: the person, signed in to the app (App Check enforced), gets a one-time
//   code, valid 10 minutes. Only its SHA-256 is stored (server-only collection, default deny).
// - redeemFileSyncLoginCode: the Mac program (no App Check, no auth) trades the code for a custom
//   token, an App Check token of the «file-sync» Web App and the email. The code is gone afterwards,
//   whatever the outcome. Unknown codes are counted globally (`rate-limits/fileSyncLoginRedeemFailures`);
//   past the limit every redeem is refused with `resource-exhausted` until the window ends.

import { getAppCheck } from 'firebase-admin/app-check';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, onCall } from 'firebase-functions/v2/https';

import {
  CODE_TTL_MILLIS, CODE_WINDOW_MILLIS, codeId, decideCreate, decideRedeem, generateCode, isRedeemThrottled, LOGIN_APP_CHECK_TTL_MILLIS,
  LOGIN_CODE_COLLECTION, normalizeCode, recordRedeemFailure, REDEEM_FAIL_LIMIT, REDEEM_FAIL_WINDOW_MILLIS, REDEEM_THROTTLE_DOC,
  type LoginCodeDoc, type RedeemThrottleState, type UserDoc,
} from './login-code.logic';
import { FILE_SYNC_APP_ID } from './mint-app-check-token';

const rateDocPath = (uid: string) => `rate-limits/fileSyncLoginCode_${uid}`;

export interface CreateLoginCodeResult { code: string; expiresAt: number }

export const createFileSyncLoginCode = onCall(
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

export const redeemFileSyncLoginCode = onCall(
  // No App Check and no auth: the caller is the Mac program that has neither yet. The code is the proof.
  { region: 'europe-west6', enforceAppCheck: false, cors: false },
  async (request): Promise<RedeemLoginCodeResult> => {
    const data = request.data as { code?: unknown; tenantId?: unknown } | undefined;
    const normalized = normalizeCode(data?.code);
    // a malformed request never burns a valid code: everything checkable without the code comes first
    if (!normalized || typeof data?.tenantId !== 'string' || data.tenantId === '') throw new HttpsError('invalid-argument', 'invalid-argument');
    const db = getFirestore();
    const throttleRef = db.doc(REDEEM_THROTTLE_DOC);

    // paused after a burst of unknown codes: checked before the code is read, so a paused redeem never burns it
    const throttleSnap = await throttleRef.get();
    if (isRedeemThrottled(throttleSnap.exists ? (throttleSnap.data() as RedeemThrottleState) : undefined, Date.now())) {
      logger.warn('redeemFileSyncLoginCode throttled');
      throw new HttpsError('resource-exhausted', 'resource-exhausted');
    }
    const ref = db.doc(`${LOGIN_CODE_COLLECTION}/${codeId(normalized)}`);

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
    const decision = decideRedeem({ stored, tenantId: data.tenantId, now: Date.now(), userDoc, authDisabled: authUser ? authUser.disabled : true });
    if (!decision.ok) {
      logger.warn('redeemFileSyncLoginCode refused', { reason: decision.code });
      if (decision.code === 'not-found') await countUnknownCode(throttleRef);
      throw new HttpsError(decision.code, decision.code);
    }

    // the Mac keys its Keychain entry by email: an account without one cannot be connected
    if (!authUser?.email) throw new HttpsError('failed-precondition', 'failed-precondition');
    const customToken = await getAuth().createCustomToken(decision.uid);
    const { token, ttlMillis } = await getAppCheck().createToken(FILE_SYNC_APP_ID, { ttlMillis: LOGIN_APP_CHECK_TTL_MILLIS });
    logger.info('redeemFileSyncLoginCode', { uid: decision.uid, tenantId: stored?.tenantId });
    return { customToken, appCheckToken: token, appCheckExpireTimeMillis: Date.now() + ttlMillis, email: authUser.email };
  },
);

/**
 * Counts one unknown-code refusal. The refusal that reaches the limit logs a single error
 * (`redeemFileSyncLoginCode burst`) for log-based alerting. A failed count is logged, never thrown:
 * the caller still gets its `not-found`.
 */
async function countUnknownCode(throttleRef: FirebaseFirestore.DocumentReference): Promise<void> {
  try {
    const tripped = await throttleRef.firestore.runTransaction(async (tx) => {
      const snap = await tx.get(throttleRef);
      const { next, tripped } = recordRedeemFailure(snap.exists ? (snap.data() as RedeemThrottleState) : undefined, Date.now());
      tx.set(throttleRef, next);
      return tripped;
    });
    if (tripped) logger.error('redeemFileSyncLoginCode burst', { limit: REDEEM_FAIL_LIMIT, windowMinutes: REDEEM_FAIL_WINDOW_MILLIS / 60_000 });
  } catch (error) {
    logger.error('redeemFileSyncLoginCode failure count failed', { error: String(error) });
  }
}
