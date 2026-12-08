// apps/functions/src/privacy/log-retention.ts
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { DateFormat, getTodayStr, subDuration } from '@okr/shared-util-core';
import { SUBJECT_DATA_MAP } from './subject-data-map';

export const LOG_BATCH_SIZE = 500;
export const LOG_MAX_BATCHES = 20;

/** Log collection → its StoreDateTime field. */
const LOGS = [
  { collection: 'sessions', dateField: 'startedAt' },
  { collection: 'activities', dateField: 'timestamp' },
] as const;

/**
 * Nightly job: deletes log docs older than the period the subject-data map declares for the collection, so the
 * register and the Datenschutzerklärung state what really happens. A backlog larger than the cap is finished in
 * the following nights.
 */
export async function runLogRetention(): Promise<void> {
  const db = getFirestore();
  for (const { collection, dateField } of LOGS) {
    const months = SUBJECT_DATA_MAP.find((e) => e.collection === collection)?.retention?.months;
    if (typeof months !== 'number') throw new Error(`logRetention: no retention period declared for ${collection}`);
    const cutoff = subDuration(getTodayStr(DateFormat.StoreDateTime), { months }, DateFormat.StoreDateTime);

    let deleted = 0;
    for (let i = 0; i < LOG_MAX_BATCHES; i++) {
      // `> ''` keeps docs without a date: their age is unknown
      const snap = await db.collection(collection)
        .where(dateField, '>', '')
        .where(dateField, '<', cutoff)
        .limit(LOG_BATCH_SIZE)
        .get();
      if (snap.size === 0) break;
      const batch = db.batch();
      snap.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
      deleted += snap.size;
      if (snap.size < LOG_BATCH_SIZE) break;
    }
    logger.info(`logRetention: deleted ${deleted} ${collection} older than ${cutoff}`);
  }
}
