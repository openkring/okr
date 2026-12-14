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
import { KNOWN_NETWORK_RETENTION_MS } from './known-networks';

const DAY_MS = 24 * 60 * 60 * 1000;
export const CLEAR_AFTER_MS = 90 * DAY_MS;
export const DELETE_AFTER_MS = 365 * DAY_MS;
const BATCH_SIZE = 400;
/** documents examined per collection and run */
export const MAX_DOCS_PER_RUN = 20_000;

const isoBefore = (now: string, ms: number): string => new Date(Date.parse(now) - ms).toISOString();

interface Plan {
  collection: string;
  timeField: string;
  holdField: string;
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
  const clearCutoff = isoBefore(now, CLEAR_AFTER_MS);
  const deleteCutoff = isoBefore(now, DELETE_AFTER_MS);
  const base = db.collection(plan.collection).where(plan.timeField, '<', clearCutoff).orderBy(plan.timeField);
  let cleared = 0;
  let deleted = 0;
  let scanned = 0;
  let cursor: DocumentSnapshot | undefined;
  let batch = db.batch();
  let pending = 0;
  const flush = async (): Promise<void> => {
    if (!pending) return;
    await batch.commit();
    batch = db.batch();
    pending = 0;
  };
  while (scanned < MAX_DOCS_PER_RUN) {
    const page = await (cursor ? base.startAfter(cursor) : base).limit(BATCH_SIZE).get();
    if (page.empty) break;
    for (const doc of page.docs) {
      scanned++;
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
      if (++pending >= BATCH_SIZE) await flush();
    }
    cursor = page.docs[page.docs.length - 1];
    if (page.size < BATCH_SIZE) break;
  }
  await flush();
  if (scanned >= MAX_DOCS_PER_RUN) logger.warn(`runSecurityRetention: ${plan.collection} hit the cap of ${MAX_DOCS_PER_RUN} docs, the next run continues`);
  return { cleared, deleted };
}

/** NIGHTLY job: see the file header. */
export async function runSecurityRetention(now: string = new Date().toISOString()): Promise<void> {
  const db = getFirestore();
  const activities = await sweep(db, { collection: SecurityActivityCollection, timeField: 'at', holdField: 'hold' }, now);
  const events = await sweep(
    db,
    { collection: SecurityEventCollection, timeField: 'createdAt', holdField: 'legalHold', history: SecurityEventHistoryCollection },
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
