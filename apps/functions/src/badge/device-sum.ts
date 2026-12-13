// apps/functions/src/badge/device-sum.ts
//
// The native iOS badge of a DEVICE (design 2026-12-13-kring-portal-push-badge-design §3).
//
// The iOS portal holds one account per tenant and registers its one FCM token on every one of them
// (`syncPortalDevice`). `aps.badge` is absolute, so a push must carry the sum over every account
// that holds the token (the device group), not the receiving account's own sum — else each push
// would overwrite the icon with one tenant's count. For a single-tenant iOS app the group is the one
// account and the value is unchanged. Android and web tokens keep the account's sum: their apps are
// single-tenant (spec 1.179 Q7), and the extra lookup would buy nothing.

import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { deviceBadgeSum, groupUidsByToken, type PushTokenPlatform } from '@okr/shared-util-core';
import { readBadgeSums } from './ledger';

/** The slice of a delivery target the device sum needs. */
export interface BadgeTarget {
  token: string;
  uid: string;
  platform?: PushTokenPlatform;
}

/** Firestore allows 30 values in an `in` filter. */
const IN_LIMIT = 30;

/**
 * The accounts holding each token: one collection-group query per 30 tokens (index
 * `fcmTokens.token`, collection-group scope). The doc's parent's parent is `users/{uid}`.
 */
export async function accountsHoldingTokens(tokens: string[]): Promise<Map<string, string[]>> {
  const unique = [...new Set(tokens.filter((t) => !!t))];
  const rows: { token: string; uid: string }[] = [];
  const db = getFirestore();
  for (let start = 0; start < unique.length; start += IN_LIMIT) {
    const snap = await db.collectionGroup('fcmTokens').where('token', 'in', unique.slice(start, start + IN_LIMIT)).get();
    for (const doc of snap.docs) {
      const uid = doc.ref.parent.parent?.id;
      const token = doc.data()['token'];
      if (uid && typeof token === 'string') rows.push({ token, uid });
    }
  }
  return groupUidsByToken(rows);
}

/**
 * The badge per target: the device sum for iOS tokens, the account's own sum for the others.
 * Never throws: a failed group lookup falls back to the account sums, a failed ledger read to no
 * badge — a push is never held up by its badge.
 */
export async function readTargetBadges(
  targets: BadgeTarget[],
  context: string,
): Promise<(target: BadgeTarget) => number | undefined> {
  let groups = new Map<string, string[]>();
  try {
    groups = await accountsHoldingTokens(targets.filter((t) => t.platform === 'ios').map((t) => t.token));
  } catch (err) {
    logger.warn(`${context}: device group lookup failed, using the account badge:`, err);
  }
  const uids = new Set<string>(targets.map((t) => t.uid).filter((uid) => !!uid));
  for (const group of groups.values()) group.forEach((uid) => uids.add(uid));
  let sums = new Map<string, number | undefined>();
  try {
    sums = await readBadgeSums([...uids]);
  } catch (err) {
    logger.warn(`${context}: badge ledger read failed, sending without badge:`, err);
  }
  return (target) => {
    if (!target.uid) return undefined;
    const group = target.platform === 'ios' ? groups.get(target.token) : undefined;
    if (!group || group.length === 0) return sums.get(target.uid);
    return deviceBadgeSum(group.includes(target.uid) ? group : [...group, target.uid], sums);
  };
}
