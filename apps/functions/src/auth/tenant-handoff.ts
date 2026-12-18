// apps/functions/src/auth/tenant-handoff.ts
//
// Switching apps without signing in again — see tenant-handoff.logic.ts for the flow.
// - createTenantHandoff: the signed-in person asks for a code for their own login in another tenant.
// - redeemTenantHandoff: the target app (App Check, not signed in yet) trades it for a custom token.
//   The code is deleted in the same transaction that reads it, whatever the outcome.

import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, onCall } from 'firebase-functions/v2/https';

import { checkRateLimit } from '../publicApi/rateLimit';
import { loginTenantsOf } from './login-tenants';
import {
  decideRedeem, generateHandoffCode, HANDOFF_COLLECTION, HANDOFF_LIMIT, HANDOFF_TTL_MILLIS, handoffId, isHandoffCode,
  pickTargetAccount, type HandoffDoc, type HandoffUserDoc,
} from './tenant-handoff.logic';

export interface CreateTenantHandoffResult { code: string; expiresAt: number }

export const createTenantHandoff = onCall(
  { region: 'europe-west6', enforceAppCheck: true },
  async (request): Promise<CreateTenantHandoffResult> => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'unauthenticated');
    const targetTenantId = (request.data as { tenantId?: unknown } | undefined)?.tenantId;

    const db = getFirestore();
    const { accounts } = await loginTenantsOf(db, uid);
    const target = pickTargetAccount(accounts, targetTenantId);
    if (!target.ok) {
      logger.info('createTenantHandoff refused', { uid, targetTenantId, code: target.code });
      throw new HttpsError(target.code, target.code);
    }
    const rate = await checkRateLimit(HANDOFF_LIMIT.bucket, uid, HANDOFF_LIMIT);
    if (!rate.allowed) throw new HttpsError('resource-exhausted', 'resource-exhausted');

    const code = generateHandoffCode();
    const now = Date.now();
    const doc: HandoffDoc = { uid: target.uid, tenantId: target.tenantId, fromUid: uid, createdAt: now, expiresAt: now + HANDOFF_TTL_MILLIS };
    // `expireAt` lets a Firestore TTL policy remove codes that were never redeemed
    await db.doc(`${HANDOFF_COLLECTION}/${handoffId(code)}`).set({ ...doc, expireAt: Timestamp.fromMillis(doc.expiresAt) });
    logger.info('createTenantHandoff', { fromUid: uid, uid: target.uid, tenantId: target.tenantId });
    return { code, expiresAt: doc.expiresAt };
  },
);

export interface RedeemTenantHandoffResult { token: string; uid: string }

export const redeemTenantHandoff = onCall(
  // No auth: the caller is the target app, not signed in there yet. The 256-bit code is the proof.
  { region: 'europe-west6', enforceAppCheck: true },
  async (request): Promise<RedeemTenantHandoffResult> => {
    const data = request.data as { code?: unknown; tenantId?: unknown } | undefined;
    if (!isHandoffCode(data?.code) || typeof data?.tenantId !== 'string') throw new HttpsError('invalid-argument', 'invalid-argument');

    const db = getFirestore();
    const ref = db.doc(`${HANDOFF_COLLECTION}/${handoffId(data.code)}`);
    const stored = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return undefined;
      tx.delete(ref);
      return snap.data() as HandoffDoc;
    });

    const userSnap = stored ? await db.doc(`users/${stored.uid}`).get() : undefined;
    let authDisabled: boolean | undefined;
    if (stored && userSnap?.exists) {
      try {
        authDisabled = (await getAuth().getUser(stored.uid)).disabled;
      } catch (error) {
        if ((error as { code?: string }).code !== 'auth/user-not-found') throw new HttpsError('unavailable', 'unavailable');
      }
    }
    const decision = decideRedeem({
      stored, tenantId: data.tenantId, now: Date.now(), authDisabled,
      userDoc: userSnap?.exists ? (userSnap.data() as HandoffUserDoc) : undefined,
    });
    if (!decision.ok) {
      logger.info('redeemTenantHandoff refused', { tenantId: data.tenantId, code: decision.code });
      throw new HttpsError(decision.code, decision.code);
    }
    const token = await getAuth().createCustomToken(decision.uid);
    logger.info('redeemTenantHandoff', { uid: decision.uid, fromUid: stored?.fromUid, tenantId: data.tenantId });
    return { token, uid: decision.uid };
  },
);
