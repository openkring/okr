// apps/functions/src/auth/tenant-handoff.ts
//
// Switching apps without signing in again — see tenant-handoff.logic.ts for the flow and the link model.
// - createTenantHandoff: the signed-in person asks for a code for their own login in another tenant;
//   unless the two logins are linked, the target login's password must come along (and makes the link).
// - redeemTenantHandoff: the target app (App Check, not signed in yet) trades it for a custom token.
//   The code is deleted in the same transaction that reads it, whatever the outcome.
// - linkedLoginTenants: the tenants the caller switches to without a password (for the switcher).
// - dropLoginLinks: called where an admin sets a login's password.

import { getAuth } from 'firebase-admin/auth';
import { type Firestore, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';

import { onSecureCall } from '../_shared/secure-call';

import { checkRateLimit } from '../publicApi/rateLimit';
import { clientIpOf } from '../security/geo';
import { isSignInBlocked } from '../security/sign-in-block';
import { tenantAppDomain } from './login-id';
import { type LoginAccount, loginTenantsOf } from './login-tenants';
import { verifyPassword, WEB_API_KEY } from './login-with-login-id';
import {
  decideRedeem, generateHandoffCode, HANDOFF_COLLECTION, HANDOFF_LIMIT, HANDOFF_TTL_MILLIS, handoffId, isHandoffCode,
  LINK_COLLECTION, LINK_PASSWORD_LIMIT, linkedLogins, linkId, newLink, pickTargetAccount,
  type HandoffDoc, type HandoffUserDoc, type LoginLinkDoc,
} from './tenant-handoff.logic';

/** The current Auth email of each login (uid → email); a login without Auth account or email is left out. */
async function authEmails(uids: string[]): Promise<Map<string, string>> {
  const emails = new Map<string, string>();
  for (let i = 0; i < uids.length; i += 100) {
    const { users } = await getAuth().getUsers(uids.slice(i, i + 100).map((uid) => ({ uid })));
    users.forEach((u) => { if (u.email) emails.set(u.uid, u.email); });
  }
  return emails;
}

/** The logins of the person that `uid` reaches through valid links, `uid` included. */
async function reachableLogins(db: Firestore, uid: string, personKey: string, accounts: LoginAccount[]): Promise<{ reached: Set<string>; emails: Map<string, string> }> {
  const uids = [...new Set([uid, ...accounts.map((a) => a.uid)])];
  const [emails, linkSnap] = await Promise.all([
    authEmails(uids),
    db.collection(LINK_COLLECTION).where('personKey', '==', personKey).get(),
  ]);
  const links = linkSnap.docs.map((d) => d.data() as LoginLinkDoc).filter((l) => l.uids.every((u) => uids.includes(u)));
  return { reached: linkedLogins(uid, links, emails), emails };
}

/** An admin's impersonation session (createCustomToken op) never hands over: it proves nothing about the person. */
function isImpersonated(request: CallableRequest<unknown>): boolean {
  return !!request.auth?.token?.['impersonatedBy'];
}

/** For listMyLoginTenants: the tenants the caller switches to without a password. Never throws. */
export async function linkedLoginTenants(db: Firestore, uid: string, personKey: string, accounts: LoginAccount[]): Promise<string[]> {
  try {
    const { reached } = await reachableLogins(db, uid, personKey, accounts);
    return [...new Set(accounts.filter((a) => reached.has(a.uid)).flatMap((a) => a.tenants))].sort();
  } catch (error) {
    logger.warn('linkedLoginTenants failed, every switch asks for the password', { error: String(error) });
    return [];
  }
}

/** Ends every link of a login (an admin set its password: from now on it proves nothing about the person). */
export async function dropLoginLinks(uid: string): Promise<void> {
  const db = getFirestore();
  const snap = await db.collection(LINK_COLLECTION).where('uids', 'array-contains', uid).get();
  if (snap.empty) return;
  const batch = db.batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  logger.info('dropLoginLinks', { uid, count: snap.size });
}

export interface CreateTenantHandoffResult { code: string; expiresAt: number }

export const createTenantHandoff = onSecureCall('createTenantHandoff',
  { region: 'europe-west6', enforceAppCheck: true, secrets: [WEB_API_KEY] },
  async (request): Promise<CreateTenantHandoffResult> => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'unauthenticated');
    if (isImpersonated(request)) throw new HttpsError('permission-denied', 'impersonated');
    const data = request.data as { tenantId?: unknown; password?: unknown } | undefined;

    const db = getFirestore();
    const { personKey, accounts } = await loginTenantsOf(db, uid);
    const target = pickTargetAccount(accounts, data?.tenantId);
    if (!target.ok) {
      logger.info('createTenantHandoff refused', { uid, targetTenantId: data?.tenantId, code: target.code });
      throw new HttpsError(target.code, target.code);
    }
    const rate = await checkRateLimit(HANDOFF_LIMIT.bucket, uid, HANDOFF_LIMIT);
    if (!rate.allowed) throw new HttpsError('resource-exhausted', 'resource-exhausted');

    const { reached, emails } = await reachableLogins(db, uid, personKey, accounts);
    if (!reached.has(target.uid)) {
      // not linked yet: the person proves the target login by its password, typed in this session
      const password = typeof data?.password === 'string' ? data.password : '';
      if (!password) throw new HttpsError('failed-precondition', 'password-required');
      const targetEmail = emails.get(target.uid);
      if (!targetEmail) throw new HttpsError('failed-precondition', 'no-password-login');
      const attempt = await checkRateLimit(LINK_PASSWORD_LIMIT.bucket, target.uid, LINK_PASSWORD_LIMIT);
      if (!attempt.allowed) throw new HttpsError(attempt.unavailable ? 'unavailable' : 'resource-exhausted', 'too-many-attempts');
      const appCheckToken = (request.rawRequest.headers['x-firebase-appcheck'] as string | undefined) ?? '';
      let outcome: Awaited<ReturnType<typeof verifyPassword>>;
      try {
        outcome = await verifyPassword(targetEmail, password, appCheckToken, await tenantAppDomain(target.tenantId));
      } catch (error) {
        logger.error('createTenantHandoff: password check failed — check IDENTITY_TOOLKIT_APIKEY and the target appDomain', { error: String(error) });
        outcome = 'error';
      }
      if (outcome === 'invalid') {
        logger.info('createTenantHandoff: wrong password for the link', { uid, targetUid: target.uid });
        throw new HttpsError('permission-denied', 'wrong-password');
      }
      if (outcome === 'throttled') throw new HttpsError('resource-exhausted', 'too-many-attempts');
      if (outcome !== 'ok') throw new HttpsError('unavailable', 'unavailable');
      await db.doc(`${LINK_COLLECTION}/${linkId(uid, target.uid)}`).set(newLink(uid, target.uid, personKey, emails, Date.now()));
      logger.info('createTenantHandoff: linked', { uid, targetUid: target.uid });
    }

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

export const redeemTenantHandoff = onSecureCall('redeemTenantHandoff',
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
    // after the code is used up: it lives for 2 minutes and the app asks once, a new switch makes a new one
    const userAgent = String(request.rawRequest.headers['user-agent'] ?? '');
    if (await isSignInBlocked({ uid: decision.uid, ip: clientIpOf(request.rawRequest), userAgent, method: 'handoff', user: userSnap?.data() })) {
      logger.info('redeemTenantHandoff refused', { tenantId: data.tenantId, code: 'permission-denied' });
      throw new HttpsError('permission-denied', 'permission-denied');
    }
    const token = await getAuth().createCustomToken(decision.uid);
    logger.info('redeemTenantHandoff', { uid: decision.uid, fromUid: stored?.fromUid, tenantId: data.tenantId });
    return { token, uid: decision.uid };
  },
);
