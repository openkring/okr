// The per-user hourly counters of spec 1.228 (§4.4 E1, §8a M1–M2), in `security-counters` (UTC hour, beside
// logActivity's `activity_` call cap; TTL on `expireAt`, COUNTER_TTL_MS):
// - `exportRows_<hash16(uid)>_<yyyyMMddHH>` (field `rows`): server exports (recordServerExport) and client pii
//   exports and prints (logActivity) add their rows, so E1 sees one atomic hourly total that a flood of other
//   activities cannot cut;
// - `mailRecipients_<hash16(uid)>_<yyyyMMddHH>` (field `recipients`): every mailing of a user adds its recipients
//   (recordMassMailing), so a send split into small batches still crosses MASS_MAILING_MIN.
//
// Window: the previous plus the current UTC-hour bucket, so 499 rows at 12:59 and 1 at 13:01 still cross. It
// over-counts (up to two hours), which errs toward detecting. Counting never throws: a failure gives undefined.
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { hash16 } from './counters';
import { utcHourOf } from './events';
import { COUNTER_TTL_MS } from './limits';

const HOUR_MS = 60 * 60 * 1000;

export type HourlyKind = 'exportRows' | 'mailRecipients';

/** the field that holds the bucket's total */
const FIELD: Record<HourlyKind, string> = { exportRows: 'rows', mailRecipients: 'recipients' };

const counterRef = (kind: HourlyKind, uid: string, hour: string) =>
  getFirestore().collection(SecurityCountersCollection).doc(`${kind}_${hash16(uid)}_${hour}`);

const amountIn = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The previous bucket's total; 0 when it is missing or the read fails. */
async function previousTotal(kind: HourlyKind, uid: string, now: Date): Promise<number> {
  try {
    return amountIn((await counterRef(kind, uid, utcHourOf(new Date(now.getTime() - HOUR_MS))).get()).get(FIELD[kind]));
  } catch {
    return 0;
  }
}

/**
 * Adds `n` to the user's current `kind` bucket. Returns the window totals (previous bucket + current) before and
 * after this call; undefined when the counter transaction fails (logged with its code only). Never throws.
 * A threshold T is crossed by this call exactly when `before < T <= after`.
 */
export async function countHourlyWindow(
  kind: HourlyKind, uid: string, n: number, now: Date,
): Promise<{ before: number; after: number } | undefined> {
  const hour = utcHourOf(now);
  const ref = counterRef(kind, uid, hour);
  const field = FIELD[kind];
  const [prev, current] = await Promise.all([
    previousTotal(kind, uid, now),
    getFirestore().runTransaction(async (tx) => {
      const before = amountIn((await tx.get(ref)).get(field));
      const after = before + n;
      tx.set(ref, { kind, hour, [field]: after, expireAt: Timestamp.fromMillis(now.getTime() + COUNTER_TTL_MS) });
      return { before, after };
    }).catch((error: unknown) => {
      logger.warn(`${kind}: counting failed (${safeErrorCode(error)})`);
      return undefined;
    }),
  ]);
  return current ? { before: prev + current.before, after: prev + current.after } : undefined;
}
