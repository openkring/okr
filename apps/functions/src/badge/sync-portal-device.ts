// apps/functions/src/badge/sync-portal-device.ts
//
// The iOS portal's device registration (design 2026-12-13-kring-portal-push-badge-design §4, §6).
//
// The portal keeps one account per tenant signed in on the device, but only the open tenant has a
// Firestore session. So the open app sends the device's FCM token together with an ID TOKEN of each
// other signed-in account: the ID token proves that the account's session is on this device. This
// callable then writes the token on every proven account (so each tenant's pushes reach the device
// and the device group of §3 is complete) and returns each account's badge sum for the chooser.
// `remove` takes ID tokens of accounts being signed out from the chooser: their token doc and their
// tenant's Matrix pusher go, nothing else.
//
// Nothing is ever written for an account without a valid, unrevoked ID token, and no other account's
// data is returned than the proven ones' badge sums.

import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { fcmTokenDocId, pusherAppIdFor } from '@okr/shared-util-core';
import { checkRateLimit, matrixAdminToken } from '../matrix-simple/shared';
import { removeMatrixPushers } from '../matrix-simple/push';
import { platformOf } from '../srv/push';
import { readBadgeSums } from './ledger';

import { onSecureCall } from '../_shared/secure-call';
/** The chooser keeps at most 50 tenants (`portal.util` MAX_SAVED). */
export const MAX_PORTAL_ACCOUNTS = 50;
/** FCM tokens are ~160 characters; anything far longer is not one. */
const MAX_TOKEN_LENGTH = 4096;

export interface PortalDeviceBadge {
  tenantId: string;
  /** The account's ledger sum, `null` while the app has not written the ledger. */
  count: number | null;
}

/** The ID tokens of a request field: strings only, de-duplicated, capped. */
export function idTokensOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((t): t is string => typeof t === 'string' && t.length > 0 && t.length < 8192))]
    .slice(0, MAX_PORTAL_ACCOUNTS);
}

/**
 * Which accounts get the token and which lose it: the caller and every proven `accounts` uid, minus
 * the proven `remove` uids (a sign-out wins over a sync in the same call).
 */
export function portalSyncPlan(callerUid: string, accountUids: string[], removeUids: string[]): { sync: string[]; remove: string[] } {
  const remove = [...new Set(removeUids.filter((uid) => !!uid))];
  const sync = [...new Set([callerUid, ...accountUids].filter((uid) => !!uid && !remove.includes(uid)))];
  return { sync, remove };
}

/** A user doc that can receive pushes: present and not archived. Its tenant is its first tenant. */
export function portalAccountTenant(data: Record<string, unknown> | undefined): string | undefined {
  if (!data || data['isArchived'] === true) return undefined;
  const tenants = data['tenants'];
  const first = Array.isArray(tenants) ? tenants[0] : undefined;
  return typeof first === 'string' && first ? first : undefined;
}

async function verifiedUids(idTokens: string[]): Promise<string[]> {
  const results = await Promise.allSettled(idTokens.map((t) => getAuth().verifyIdToken(t, true)));
  return results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.uid] : []));
}

export const syncPortalDevice = onSecureCall('syncPortalDevice',
  { cors: true, region: 'europe-west6', enforceAppCheck: true, secrets: [matrixAdminToken] },
  async (request): Promise<{ badges: PortalDeviceBadge[] }> => {
    const callerUid = request.auth?.uid;
    if (!callerUid) throw new HttpsError('unauthenticated', 'Must be authenticated');
    checkRateLimit(callerUid, 'syncPortalDevice', 20);

    const data = (request.data ?? {}) as { token?: unknown; platform?: unknown; accounts?: unknown; remove?: unknown };
    // No token (push not allowed on this device): the counts only, nothing is written.
    const token = typeof data.token === 'string' ? data.token : '';
    if (token.length > MAX_TOKEN_LENGTH) throw new HttpsError('invalid-argument', 'token is too long');
    const platform = platformOf(data.platform);

    const [accountUids, removeUids] = await Promise.all([
      verifiedUids(idTokensOf(data.accounts)),
      verifiedUids(idTokensOf(data.remove)),
    ]);
    const plan = portalSyncPlan(callerUid, accountUids, removeUids);
    const db = getFirestore();
    const docId = token ? fcmTokenDocId(token) : '';

    // Sign-outs from the chooser: the token doc and this tenant's pusher only (the other tenants on
    // the device share the pushkey under their own app_id). Best effort per account.
    await Promise.all(plan.remove.map(async (uid) => {
      try {
        if (!token) return;
        const tenantId = portalAccountTenant((await db.collection('users').doc(uid).get()).data());
        await db.collection('users').doc(uid).collection('fcmTokens').doc(docId).delete();
        if (tenantId) await removeMatrixPushers(uid, [token], 'syncPortalDevice', pusherAppIdFor(tenantId, true));
      } catch (err) {
        logger.warn('syncPortalDevice: removing a signed-out account failed (ignored):', err);
      }
    }));

    const snaps = plan.sync.length > 0 ? await db.getAll(...plan.sync.map((uid) => db.collection('users').doc(uid))) : [];
    const live = snaps.flatMap((snap) => {
      const tenantId = portalAccountTenant(snap.exists ? snap.data() : undefined);
      return tenantId ? [{ uid: snap.id, tenantId }] : [];
    });
    if (token) await Promise.all(live.map(({ uid }) => db.collection('users').doc(uid).collection('fcmTokens').doc(docId).set(
      { token, updatedAt: FieldValue.serverTimestamp(), ...(platform ? { platform } : {}) },
      { merge: true },
    )));

    let sums = new Map<string, number | undefined>();
    try {
      sums = await readBadgeSums(live.map((a) => a.uid));
    } catch (err) {
      logger.warn('syncPortalDevice: badge ledger read failed, counts unknown:', err);
    }
    // Counts only, never a uid or a token in the log.
    logger.info(`syncPortalDevice: ${token ? 'token on' : 'counts of'} ${live.length} account(s), removed from ${plan.remove.length}`);
    return { badges: live.map(({ uid, tenantId }) => ({ tenantId, count: sums.get(uid) ?? null })) };
  },
);
