// The per-user pii export rows counter (spec 1.228 §4.4, E1): `security-counters/exportRows_<hash16(uid)>_<yyyyMMddHH>`
// (UTC hour, beside logActivity's `activity_` call cap; 7-day TTL on `expireAt`). Server exports (recordServerExport)
// and client pii exports and prints (logActivity) add their rows in a transaction, so E1 sees one atomic hourly
// total that a flood of other activities cannot cut.
//
// Window: the previous plus the current UTC-hour bucket, so 499 rows at 12:59 and 1 at 13:01 still cross. It
// over-counts (up to two hours), which errs toward detecting. Counting never throws: a failure gives undefined.
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { hash16 } from './counters';
import { utcHourOf } from './events';

const HOUR_MS = 60 * 60 * 1000;
/** the counter docs expire like logActivity's cap counter */
const COUNTER_TTL_MS = 7 * 24 * HOUR_MS;

const counterRef = (uid: string, hour: string) =>
  getFirestore().collection(SecurityCountersCollection).doc(`exportRows_${hash16(uid)}_${hour}`);

const rowsIn = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The previous bucket's rows; 0 when it is missing or the read fails. */
async function previousRows(uid: string, now: Date): Promise<number> {
  try {
    return rowsIn((await counterRef(uid, utcHourOf(new Date(now.getTime() - HOUR_MS))).get()).get('rows'));
  } catch {
    return 0;
  }
}

/**
 * Adds `rows` to the user's current bucket. Returns the window totals (previous bucket + current) before and
 * after this export; undefined when the counter transaction fails (logged with its code only). Never throws.
 * E1 crosses with this export exactly when `before < EXPORT_BURST_ROWS <= after`.
 */
export async function countPiiRows(uid: string, rows: number, now: Date): Promise<{ before: number; after: number } | undefined> {
  const hour = utcHourOf(now);
  const ref = counterRef(uid, hour);
  const [prev, current] = await Promise.all([
    previousRows(uid, now),
    getFirestore().runTransaction(async (tx) => {
      const before = rowsIn((await tx.get(ref)).get('rows'));
      const after = before + rows;
      tx.set(ref, { kind: 'exportRows', hour, rows: after, expireAt: Timestamp.fromMillis(now.getTime() + COUNTER_TTL_MS) });
      return { before, after };
    }).catch((error: unknown) => {
      logger.warn(`export rows: counting failed (${safeErrorCode(error)})`);
      return undefined;
    }),
  ]);
  return current ? { before: prev + current.before, after: prev + current.after } : undefined;
}
