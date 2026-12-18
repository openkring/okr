// Nightly retention of the security event detection (spec 1.228 §7): ip/userAgent of activities and
// events are cleared after 90 days, activities and events (with their case history) are deleted after
// 1 year, known-networks docs not touched for 90 days are dropped. Forensic reports (`security-reports/` in the private
// bucket) are deleted after 1 year, also those about a held event: they are copies. A hold (activity `hold`, event
// `legalHold`) exempts a doc from all of it. The case history of an event is never edited: it is
// either kept whole or deleted whole together with its event.
//
// Two passes per collection, each over a single-field range (no composite index), paged by cursor,
// hold filtered in memory, capped per run:
// - delete pass over `ts < now − 1 y`: held docs are skipped (and re-read each night, they are few);
// - clear pass over `watermark ≤ ts < now − 90 d`: the watermark (`security-counters/retention_<collection>`,
//   server-only, the last cleared cutoff in the collection's time format) keeps already-cleared docs out of
//   the range, so they never starve newly aged ones. It advances to the cutoff when the pass finished
//   within the caps, else to the last timestamp processed. No watermark yet: the pass starts at the delete
//   cutoff (older docs are deleted anyway). A held doc the pass skipped is cleared when its hold is released
//   (handle-event `releaseHold`), since the watermark has moved past it by then.
import { getFirestore, type DocumentSnapshot, type Firestore, type Query, type WriteBatch } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import {
  KnownNetworksCollection,
  SecurityCountersCollection,
  SecurityActivityCollection,
  SecurityEventCollection,
  SecurityEventHistoryCollection,
} from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { safeErrorCode } from '../_shared/error-code';
import { privateBucket } from '../_storage/private-bucket';
import { KNOWN_NETWORK_RETENTION_MS } from './known-networks';

const DAY_MS = 24 * 60 * 60 * 1000;
export const CLEAR_AFTER_MS = 90 * DAY_MS;
export const DELETE_AFTER_MS = 365 * DAY_MS;
const BATCH_SIZE = 400;
/** documents written (cleared or deleted) per collection and run */
export const MAX_WRITES_PER_RUN = 20_000;
/** documents read per collection and run: held docs are re-read every night and must not starve the rest */
export const MAX_READS_PER_RUN = 100_000;
/** The forensic reports (security-report.ts) in the private bucket. A name starts with its UTC time, yyyyMMddHHmmss. */
export const REPORT_PREFIX = 'security-reports/';
/** report files listed, and so deleted, per run */
export const MAX_REPORTS_PER_RUN = 500;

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

export interface RetentionCaps {
  reads: number;
  writes: number;
}
const DEFAULT_CAPS: RetentionCaps = { reads: MAX_READS_PER_RUN, writes: MAX_WRITES_PER_RUN };

/** Server-only watermark doc of the clear pass. */
export const watermarkIdOf = (collection: string): string => `retention_${collection}`;

class Writer {
  private batch: WriteBatch;
  private pending = 0;
  public constructor(private readonly db: Firestore) { this.batch = db.batch(); }
  public get raw(): WriteBatch { return this.batch; }
  public async added(): Promise<void> { if (++this.pending >= BATCH_SIZE) await this.flush(); }
  public async flush(): Promise<void> {
    if (!this.pending) return;
    await this.batch.commit();
    this.batch = this.db.batch();
    this.pending = 0;
  }
}

/**
 * Pages `base` (ordered by the time field) until it is exhausted or a cap is hit; `visit` returns true
 * when it wrote the doc. Returns whether the range was exhausted and the last timestamp read.
 */
async function page(
  base: Query, plan: Plan, caps: RetentionCaps, visit: (doc: DocumentSnapshot) => Promise<boolean>,
): Promise<{ done: boolean; last: string }> {
  let reads = 0;
  let writes = 0;
  let cursor: DocumentSnapshot | undefined;
  let last = '';
  for (;;) {
    if (reads >= caps.reads || writes >= caps.writes) {
      if (writes >= caps.writes) logger.warn(`runSecurityRetention: ${plan.collection} hit the write cap of ${caps.writes} docs, the next run continues`);
      if (reads >= caps.reads) logger.warn(`runSecurityRetention: ${plan.collection} hit the read cap of ${caps.reads} docs, the next run continues`);
      return { done: false, last };
    }
    const size = Math.min(BATCH_SIZE, caps.reads - reads);
    const snap = await (cursor ? base.startAfter(cursor) : base).limit(size).get();
    for (const doc of snap.docs) {
      reads++;
      last = String(doc.get(plan.timeField));
      if (await visit(doc)) writes++;
    }
    if (snap.size < size) return { done: true, last };
    cursor = snap.docs[snap.docs.length - 1];
  }
}

async function deletePass(db: Firestore, plan: Plan, deleteCutoff: string, caps: RetentionCaps): Promise<number> {
  const base = db.collection(plan.collection).where(plan.timeField, '<', deleteCutoff).orderBy(plan.timeField);
  const writer = new Writer(db);
  let deleted = 0;
  await page(base, plan, caps, async (doc) => {
    if (doc.get(plan.holdField) === true) return false;
    if (plan.history) {
      await writer.flush(); // history first: a crash leaves an event without history, never the reverse
      await deleteAll(db, doc.ref.collection(plan.history));
    }
    writer.raw.delete(doc.ref);
    deleted++;
    await writer.added();
    return true;
  });
  await writer.flush();
  return deleted;
}

async function clearPass(db: Firestore, plan: Plan, deleteCutoff: string, clearCutoff: string, caps: RetentionCaps): Promise<number> {
  const markRef = db.collection(SecurityCountersCollection).doc(watermarkIdOf(plan.collection));
  const stored = String((await markRef.get()).get('cutoff') ?? '');
  const from = stored || deleteCutoff;
  const base = db.collection(plan.collection).where(plan.timeField, '>=', from).where(plan.timeField, '<', clearCutoff).orderBy(plan.timeField);
  const writer = new Writer(db);
  let cleared = 0;
  const { done, last } = await page(base, plan, caps, async (doc) => {
    if (doc.get(plan.holdField) === true) return false;
    if (!doc.get('ip') && !doc.get('userAgent')) return false;
    writer.raw.update(doc.ref, { ip: '', userAgent: '' });
    cleared++;
    await writer.added();
    return true;
  });
  await writer.flush();
  const next = done ? clearCutoff : last || from;
  if (next > from || !stored) await markRef.set({ cutoff: next, collection: plan.collection, updatedAt: new Date().toISOString() });
  return cleared;
}

async function sweep(db: Firestore, plan: Plan, now: string, caps: RetentionCaps): Promise<{ cleared: number; deleted: number }> {
  const clearCutoff = plan.cutoff(Date.parse(now) - CLEAR_AFTER_MS);
  const deleteCutoff = plan.cutoff(Date.parse(now) - DELETE_AFTER_MS);
  const deleted = await deletePass(db, plan, deleteCutoff, caps);
  const cleared = await clearPass(db, plan, deleteCutoff, clearCutoff, caps);
  return { cleared, deleted };
}

/**
 * Deletes the report files older than 1 year, at most MAX_REPORTS_PER_RUN. The list comes in the order of the names, so the
 * oldest are first. One that cannot be deleted does not stop the others.
 */
async function deleteOldReports(now: string): Promise<number> {
  const [files] = await privateBucket().getFiles({ prefix: REPORT_PREFIX, autoPaginate: false, maxResults: MAX_REPORTS_PER_RUN });
  const cutoff = Date.parse(now) - DELETE_AFTER_MS;
  let deleted = 0;
  for (const file of files) {
    const created = Date.parse(String(file.metadata.timeCreated ?? ''));
    if (Number.isNaN(created) || created >= cutoff) continue;
    try {
      await file.delete({ ignoreNotFound: true });
      deleted++;
    } catch (error) {
      logger.error('runSecurityRetention: a report file was not deleted', { errorCode: safeErrorCode(error) });
    }
  }
  return deleted;
}

/** NIGHTLY job: see the file header. */
export async function runSecurityRetention(now: string = new Date().toISOString(), caps: RetentionCaps = DEFAULT_CAPS): Promise<void> {
  const db = getFirestore();
  const activities = await sweep(db, { collection: SecurityActivityCollection, timeField: 'at', holdField: 'hold', cutoff: isoCutoff }, now, caps);
  const events = await sweep(
    db,
    { collection: SecurityEventCollection, timeField: 'createdAt', holdField: 'legalHold', cutoff: storeCutoff, history: SecurityEventHistoryCollection },
    now,
    caps,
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
  const reportsDeleted = await deleteOldReports(now); // last: a failing bucket must not stop the rest
  logger.info('runSecurityRetention', { activities, events, knownNetworksDeleted: networks, reportsDeleted });
}
