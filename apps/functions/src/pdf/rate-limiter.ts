import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

const MIN_INTERVAL_MS = {
  admin: 60_000,        // 1 per minute
  regular: 5 * 60_000, // 1 per 5 minutes
};

/**
 * Throws resource-exhausted if the user has generated too recently.
 * isAdmin comes from `resolveIsAdmin` — the admin/contentAdmin claim or, in practice, the
 * `roles` map on the caller's `users/{uid}` document.
 *
 * `opts.scope` keeps a separate bucket (default: the shared `docGen` one) and `opts.minIntervalMs`
 * overrides the interval: the cheap donor-receipt summary must not eat the render allowance.
 */
export async function checkRateLimit(
  userId: string,
  isAdmin: boolean,
  opts?: { scope?: string; minIntervalMs?: number },
): Promise<void> {
  const db = getFirestore();
  const ref = db.collection('_rateLimits').doc(`${opts?.scope ?? 'docGen'}_${userId}`);
  const limit = opts?.minIntervalMs ?? (isAdmin ? MIN_INTERVAL_MS.admin : MIN_INTERVAL_MS.regular);

  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const now = Date.now();
    if (snap.exists) {
      const data = snap.data();
      const lastAt = data ? (data['lastAt'] as Timestamp).toMillis() : 0;
      const elapsed = now - lastAt;
      if (elapsed < limit) {
        const retryAfter = Math.round((limit - elapsed) / 1000);
        throw new HttpsError(
          'resource-exhausted',
          `Rate limit exceeded. Retry after ${retryAfter} seconds.`,
          { retryAfterSeconds: retryAfter }
        );
      }
    }
    tx.set(ref, { lastAt: Timestamp.now(), userId });
  });
}

/** Seconds until `limitMs` have passed since `lastAtMs`; 0 when the slot is free (never used, or long enough ago). */
export function retryAfterSeconds(lastAtMs: number | undefined, nowMs: number, limitMs: number): number {
  if (lastAtMs === undefined) return 0;
  const elapsed = nowMs - lastAtMs;
  return elapsed < limitMs ? Math.max(1, Math.round((limitMs - elapsed) / 1000)) : 0;
}

/**
 * Takes the caller's slot in `scope` (one call per `minIntervalMs`), or throws `resource-exhausted`. Unlike
 * `checkRateLimit`, the slot can be given back: the returned `release` restores the previous state — call it when the
 * work the slot was taken for failed, so only a successful call counts. Taking and releasing are transactions; a
 * release after another call took the slot meanwhile changes nothing.
 */
export async function reserveRateLimitSlot(userId: string, scope: string, minIntervalMs: number): Promise<() => Promise<void>> {
  const db = getFirestore();
  const ref = db.collection('_rateLimits').doc(`${scope}_${userId}`);
  const taken = Timestamp.now();
  const previous = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : undefined;
    const lastAt = data?.['lastAt'] as Timestamp | undefined;
    const retryAfter = retryAfterSeconds(lastAt?.toMillis(), taken.toMillis(), minIntervalMs);
    if (retryAfter > 0) {
      throw new HttpsError('resource-exhausted', `Rate limit exceeded. Retry after ${retryAfter} seconds.`, { retryAfterSeconds: retryAfter });
    }
    tx.set(ref, { lastAt: taken, userId });
    return data;
  });
  return async () => {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const lastAt = snap.data()?.['lastAt'] as Timestamp | undefined;
      if (!lastAt || lastAt.toMillis() !== taken.toMillis()) return;   // another call took the slot since
      if (previous) tx.set(ref, previous);
      else tx.delete(ref);
    });
  };
}
