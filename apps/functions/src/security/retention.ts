// Nightly retention of the security event detection (spec 1.228 §7): ip/userAgent of activities and
// events are cleared after 90 days, activities and events (with their case history) are deleted after
// 1 year, known-networks docs not touched for 90 days are dropped. A hold (activity `hold`, event
// `legalHold`) exempts a doc from all of it. The case history of an event is never edited: it is
// either kept whole or deleted whole together with its event.
//
// One pass per collection over `ts < now − 90 d` (a single-field range, no composite index), paged by
// cursor; hold is filtered in memory. Capped per run; the next night continues where this one stopped.
import { getFirestore, type DocumentSnapshot, type Firestore, type Query } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import {
  KnownNetworksCollection,
  SecurityActivityCollection,
  SecurityEventCollection,
  SecurityEventHistoryCollection,
} from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { KNOWN_NETWORK_RETENTION_MS } from './known-networks';

const DAY_MS = 24 * 60 * 60 * 1000;
export const CLEAR_AFTER_MS = 90 * DAY_MS;
export const DELETE_AFTER_MS = 365 * DAY_MS;
const BATCH_SIZE = 400;
/** documents written (cleared or deleted) per collection and run */
export const MAX_WRITES_PER_RUN = 20_000;
/** documents read per collection and run: held docs are re-read every night and must not starve the rest */
export const MAX_READS_PER_RUN = 100_000;

const isoBefore = (now: string, ms: number): string => new Date(Date.parse(now) - ms).toISOString();
const isoCutoff = (ms: number): string => new Date(ms).toISOString();
/** events.ts writes `createdAt` with zurichStoreDateTime (yyyyMMddHHmmss), not ISO */
const storeCutoff = (ms: number): string => zurichStoreDateTime(new Date(ms));

interface Plan {
  collection: string;
  timeField: string;
  holdField: string;
  /** format of the timestamp field and so of the cutoffs: events carry StoreDateTime, activities ISO */
  cutoff: (ms: number) => string;
  /** subcollection deleted with the doc, if any */
  history?: string;
}

async function deleteAll(db: Firestore, query: Query): Promise<void> {
  for (;;) {
    const snap = await query.limit(BATCH_SIZE).get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

async function sweep(db: Firestore, plan: Plan, now: string): Promise<{ cleared: number; deleted: number }> {
  const clearCutoff = plan.cutoff(Date.parse(now) - CLEAR_AFTER_MS);
  const deleteCutoff = plan.cutoff(Date.parse(now) - DELETE_AFTER_MS);
  const base = db.collection(plan.collection).where(plan.timeField, '<', clearCutoff).orderBy(plan.timeField);
  let cleared = 0;
  let deleted = 0;
  let reads = 0;
  let writes = 0;
  let cursor: DocumentSnapshot | undefined;
  let batch = db.batch();
  let pending = 0;
  const flush = async (): Promise<void> => {
    if (!pending) return;
    await batch.commit();
    batch = db.batch();
    pending = 0;
  };
  while (reads < MAX_READS_PER_RUN && writes < MAX_WRITES_PER_RUN) {
    const page = await (cursor ? base.startAfter(cursor) : base).limit(BATCH_SIZE).get();
    if (page.empty) break;
    for (const doc of page.docs) {
      reads++;
      if (doc.get(plan.holdField) === true) continue;
      if (String(doc.get(plan.timeField)) < deleteCutoff) {
        if (plan.history) {
          await flush(); // history first: a crash leaves an event without history, never the reverse
          await deleteAll(db, doc.ref.collection(plan.history));
        }
        batch.delete(doc.ref);
        deleted++;
      } else if (doc.get('ip') || doc.get('userAgent')) {
        batch.update(doc.ref, { ip: '', userAgent: '' });
        cleared++;
      } else continue;
      writes++;
      if (++pending >= BATCH_SIZE) await flush();
    }
    cursor = page.docs[page.docs.length - 1];
    if (page.size < BATCH_SIZE) break;
  }
  await flush();
  if (writes >= MAX_WRITES_PER_RUN) logger.warn(`runSecurityRetention: ${plan.collection} hit the write cap of ${MAX_WRITES_PER_RUN} docs, the next run continues`);
  if (reads >= MAX_READS_PER_RUN) logger.warn(`runSecurityRetention: ${plan.collection} hit the read cap of ${MAX_READS_PER_RUN} docs, the next run continues`);
  return { cleared, deleted };
}

/** NIGHTLY job: see the file header. */
export async function runSecurityRetention(now: string = new Date().toISOString()): Promise<void> {
  const db = getFirestore();
  const activities = await sweep(db, { collection: SecurityActivityCollection, timeField: 'at', holdField: 'hold', cutoff: isoCutoff }, now);
  const events = await sweep(
    db,
    { collection: SecurityEventCollection, timeField: 'createdAt', holdField: 'legalHold', cutoff: storeCutoff, history: SecurityEventHistoryCollection },
    now,
  );
  // known-networks: rememberNetwork prunes entries on every write, so a doc whose last write is older
  // than 90 days holds nothing but expired entries
  const networkCutoff = isoBefore(now, KNOWN_NETWORK_RETENTION_MS);
  let networks = 0;
  for (;;) {
    const snap = await db.collection(KnownNetworksCollection).where('updatedAt', '<', networkCutoff).limit(BATCH_SIZE).get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    networks += snap.size;
  }
  logger.info('runSecurityRetention', { activities, events, knownNetworksDeleted: networks });
}
