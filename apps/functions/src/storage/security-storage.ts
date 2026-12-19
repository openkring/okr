// Storage handlers of Plan E (spec 1.228 §4.9): W2 mass overwrite or delete, W3 encrypted content, W9 decoy object.
//
// What the events carry (firebase-functions 7.4 `StorageObjectData`): bucket, name, contentType, size, generation,
// metageneration, timeDeleted. No writer, and no flag that tells an overwrite: a finalized event of a replaced object
// looks like one of a new object (metageneration 1). With versioning off, GCS answers an overwrite with a finalize of
// the new generation plus a delete of the old one, so the delete events cover overwrites and deletes alike and the
// finalize counts nothing for W2 (one overwrite is never counted twice). With versioning on, the old generation is
// archived (`onObjectArchived`), which we have no trigger for: not covered. Not confirmed against a live bucket.
//
// - W2: one counter per bucket and 10-minute bucket (the wipe-check counter, subject `storage:<bucket>`), raised at
//   WIPE_THRESHOLDS.storage and at each doubling. Never locks (the lock rules are W1, W5, W9).
// - W3: a magic-byte mismatch (the first 16 bytes of an image or PDF fit no known type) counts on the bucket's counter
//   (`encrypted`, WIPE_THRESHOLDS.encrypted, again at each doubling, subject `encryptedContent:<bucket>`); a ransom-note
//   name or extension raises at once, but once per bucket and 10 minutes. The read is one ranged stream with a short
//   timeout that is destroyed when it hits; no read under 16 bytes; an empty or unreadable head is no finding. The single
//   object appears only in the activity of the raise (hashed name).
// - W9: the decoy objects from SECURITY_CANARIES (they belong to the default bucket), finalized or deleted. A mere read of
//   one is not an event here: it is seen only through the Data Access audit log of the separate canary bucket.
// - A file name may hold personal data: it is hashed, never logged, pushed or stored.
// - Never throws; resolves within AUDIT_BUDGET_MS.
import type { Readable } from 'node:stream';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions/v2';
import type { StorageEvent } from 'firebase-functions/v2/storage';
import { magicMismatch, RANSOMWARE_RULE_SCORES, ransomName, WIPE_THRESHOLDS } from '@okr/security-event-util';
import type { RansomwareRuleId } from '@okr/security-event-util';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from '../security/activity';
import { withinBudget } from '../security/activity-check';
import { canariesOf } from '../security/canaries';
import { hash16 } from '../security/counters';
import { windowStateAt } from '../security/deploy-window';
import { AUDIT_BUDGET_MS, AUDIT_MARK_RESERVE_MS, AUDIT_WINDOW_READ_MS, MAX_ID } from '../security/limits';
import { raiseSurely } from '../security/raise-surely';
import { bucketOf, claim, count, release, stepOf } from '../security/wipe-check';

const CF_NAME = 'storageSecurity';
const HEAD_BYTES = 16;
const HEAD_TIMEOUT_MS = 5000;

/** The real path of a rendering (video/video-path.util.ts, vectorize-path.util.ts): `renderings/` next to its source under an album or document dir */
const ALBUM_RENDERING = /^tenant\/[^/]+\/(?:section\/[^/]+\/album|folder\/[^/]+\/album|document)\/(?:[^/]+\/)*renderings\/[^/]+$/;

/**
 * Objects our own jobs delete or rewrite: their delete events count nothing for W2. An entry is here only when the
 * functions code does it; a prefix stays watched when in doubt.
 */
export const EXEMPT_STORAGE_PREFIXES: readonly { test: RegExp; reason: string }[] = [
  {
    test: ALBUM_RENDERING,
    reason: 'derived mp4, poster and svg files: the transcoder rewrites them and the album-source reaper deletes them (video/reap-renderings.ts)',
  },
  {
    test: /^tenant\/[^/]+\/ocr\/bill\//,
    reason: 'uploaded bill scans: reapBillScans deletes abandoned ones after 24 h and attachBillScan moves a saved one to the private bucket (ocr/reap-bill-scans.ts, bill/bill-voucher.ts)',
  },
];

export const isExemptStoragePath = (name: string): boolean => EXEMPT_STORAGE_PREFIXES.some((e) => e.test.test(name));

export interface StoredObject {
  bucket: string;
  name: string;
  contentType?: string;
  size?: number;
  generation?: number | string;
  metageneration?: number | string;
  /** the time of the event; now when missing */
  at?: Date;
}

/** The app's default bucket, or '' when it cannot be told (then a decoy name matches in any bucket: better twice than never). */
function defaultBucketName(): string {
  try {
    return getStorage().bucket().name ?? '';
  } catch {
    return '';
  }
}

/** The decoy names belong to the default bucket; the separate canary bucket is covered by the audit log. */
function isDecoy(bucket: string, name: string): boolean {
  if (!canariesOf().objects.has(name)) return false;
  const own = defaultBucketName();
  return !own || own === bucket;
}

const deadlineOf = (): number => Date.now() + AUDIT_BUDGET_MS - AUDIT_MARK_RESERVE_MS;

interface Finding {
  rule: RansomwareRuleId;
  subject: string;
  activityId: string;
  at: Date;
  autoLock: boolean;
  /** event details: no count (the event has its own) */
  details: Record<string, string>;
  total?: number;
}

/** Records the activity and raises its event. False when the raise failed for good. Never throws. */
async function raise(f: Finding, deadline: number): Promise<boolean> {
  const window = await windowStateAt(f.at, AUDIT_WINDOW_READ_MS);
  const details = { signal: f.rule, ...f.details, ...(window === 'none' ? {} : { window }) };
  let pending = false;
  try {
    pending = !await recordActivity({ type: 'ransomware', tenants: [], at: f.at.toISOString(), functionName: CF_NAME, details: { ...details, count: String(f.total ?? 1) } }, f.activityId);
  } catch (error) {
    logger.error(`${CF_NAME}: recording ${f.rule} failed (${safeErrorCode(error)})`);
  }
  return raiseSurely({
    type: 'ransomware', tenants: [], subject: f.subject, rules: [f.rule], score: RANSOMWARE_RULE_SCORES[f.rule],
    activityKey: f.activityId, at: f.at, fields: { details }, ...(f.total === undefined ? {} : { count: f.total }),
  }, { caller: CF_NAME, autoLock: f.autoLock && window === 'none', deadline, pending });
}

const objectHash = (bucket: string, name: string): string => hash16(`${bucket}/${name}`);

async function raiseDecoy(bucket: string, name: string, kind: 'finalized' | 'deleted', generation: unknown, at: Date, deadline: number): Promise<void> {
  const hash = objectHash(bucket, name);
  await raise({
    rule: 'canary', subject: `canary:${bucket}`.slice(0, MAX_ID), at, autoLock: true,
    activityId: `canary_${hash16(`${hash}|${kind}|${String(generation ?? '')}|${at.toISOString()}`)}`,
    details: { bucket: bucket.slice(0, MAX_ID), object: hash, event: kind },
  }, deadline);
}

/** The first HEAD_BYTES bytes of the object, or undefined (one attempt; the stream is destroyed on a timeout; failures are logged by code only). */
async function readHead(bucket: string, name: string): Promise<Uint8Array | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stream: Readable | undefined;
  try {
    stream = getStorage().bucket(bucket).file(name).createReadStream({ start: 0, end: HEAD_BYTES - 1 });
    stream.on('error', () => undefined); // one after the read ended would have no listener and end the process
    const source = stream;
    const read = (async (): Promise<Uint8Array> => {
      const chunks: Buffer[] = [];
      for await (const chunk of source) chunks.push(Buffer.from(chunk as Uint8Array));
      return new Uint8Array(Buffer.concat(chunks).subarray(0, HEAD_BYTES));
    })();
    read.catch(() => undefined); // a destroyed stream rejects after the timeout won
    const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), HEAD_TIMEOUT_MS); });
    const head = await Promise.race([read, timeout]);
    if (!head) logger.warn(`${CF_NAME}: reading the head timed out`);
    return head;
  } catch (error) {
    logger.warn(`${CF_NAME}: reading the head failed (${safeErrorCode(error)})`);
    return undefined;
  } finally {
    clearTimeout(timer);
    stream?.destroy();
  }
}

const isImageOrPdf = (contentType: string | undefined): boolean =>
  typeof contentType === 'string' && (contentType.toLowerCase().startsWith('image/') || contentType.toLowerCase().startsWith('application/pdf'));

async function checkObject(o: StoredObject, deadline: number): Promise<void> {
  const at = o.at ?? new Date();
  if (isDecoy(o.bucket, o.name)) {
    await raiseDecoy(o.bucket, o.name, 'finalized', o.generation, at, deadline);
    return;
  }
  if (ransomName(o.name)) {
    await raiseEncrypted(o, at, 'name', deadline);
  } else if (isImageOrPdf(o.contentType) && (o.size ?? 0) >= HEAD_BYTES) {
    const head = await readHead(o.bucket, o.name);
    if (head && head.length > 0 && magicMismatch(head, o.contentType ?? '')) await raiseEncrypted(o, at, 'magic', deadline);
  }
}

/**
 * W3 for one object. A mismatch counts on the bucket's counter and raises at the threshold and each doubling; a ransom
 * name raises at once, once per bucket and 10 minutes. Both claim their step; the claim is withdrawn when the raise fails.
 */
async function raiseEncrypted(o: StoredObject, at: Date, reason: 'magic' | 'name', deadline: number): Promise<void> {
  const key = `storage:${o.bucket}`;
  const slot = bucketOf(at);
  let total: number | undefined;
  let id = `encryptedName_${hash16(key)}_${slot}`;
  if (reason === 'magic') {
    total = (await count(key, slot, { deletes: 0, overwrites: 0, encrypted: 1 })).encrypted;
    const step = stepOf(total, WIPE_THRESHOLDS.encrypted);
    if (step < 0) return;
    id = `encryptedContent_${hash16(key)}_${slot}_${step}`;
  }
  const claimId = `wipeClaim_${id}`;
  if (!await claim(claimId)) return;
  const ok = await raise({
    rule: 'encryptedContent', subject: `encryptedContent:${o.bucket}`.slice(0, MAX_ID), at, autoLock: false, activityId: `wipe_${id}`,
    details: { bucket: o.bucket.slice(0, MAX_ID), object: objectHash(o.bucket, o.name), reason }, ...(total === undefined ? {} : { total }),
  }, deadline);
  if (!ok) await release(claimId);
}

/** W3 and W9 for a finalized object. Resolves within AUDIT_BUDGET_MS and never throws. */
export async function checkStoredObject(o: StoredObject): Promise<void> {
  const work = checkObject(o, deadlineOf()).then(() => true, (error: unknown) => { logger.error(`${CF_NAME}: failed (${safeErrorCode(error)})`); return true; });
  if (await withinBudget(work, AUDIT_BUDGET_MS) === undefined) logger.error(`${CF_NAME}: not done within ${AUDIT_BUDGET_MS} ms`);
}

async function deleteCounted(bucket: string, name: string, at: Date, generation: unknown, deadline: number): Promise<void> {
  if (isDecoy(bucket, name)) {
    await raiseDecoy(bucket, name, 'deleted', generation, at, deadline);
    return;
  }
  if (isExemptStoragePath(name)) return;
  const key = `storage:${bucket}`;
  const slot = bucketOf(at);
  const totals = await count(key, slot, { deletes: 0, overwrites: 1, encrypted: 0 });
  const step = stepOf(totals.overwrites, WIPE_THRESHOLDS.storage);
  if (step < 0) return;
  const id = `massOverwrite_${hash16(key)}_${slot}_${step}`;
  const claimId = `wipeClaim_${id}`;
  if (!await claim(claimId)) return;
  const ok = await raise({
    rule: 'massOverwrite', subject: `massOverwrite:${bucket}`.slice(0, MAX_ID), at, autoLock: false, activityId: `wipe_${id}`,
    details: { bucket: bucket.slice(0, MAX_ID), writer: 'storage' }, total: totals.overwrites,
  }, deadline);
  if (!ok) await release(claimId);
}

/** W2 and W9 for a deleted object (an overwrite arrives as a delete of the old generation). Never throws. */
export async function countStorageDelete(bucket: string, name: string, at: Date = new Date(), generation?: number | string): Promise<void> {
  const work = deleteCounted(bucket, name, at, generation, deadlineOf()).then(() => true, (error: unknown) => { logger.error(`${CF_NAME}: failed (${safeErrorCode(error)})`); return true; });
  if (await withinBudget(work, AUDIT_BUDGET_MS) === undefined) logger.error(`${CF_NAME}: not done within ${AUDIT_BUDGET_MS} ms`);
}

const eventTime = (event: StorageEvent): Date => {
  const t = new Date((event as { time?: string }).time ?? Date.now());
  return Number.isNaN(t.getTime()) ? new Date() : t;
};

/** NamedHandler of onStorageFinalized. */
export async function handleSecurityFinalized(event: StorageEvent): Promise<void> {
  const d = event?.data;
  if (!d?.bucket || !d.name) return;
  await checkStoredObject({
    bucket: d.bucket, name: d.name, contentType: d.contentType, size: Number(d.size ?? 0),
    generation: d.generation, metageneration: d.metageneration, at: eventTime(event),
  });
}

/** NamedHandler of onStorageDeleted. */
export async function handleSecurityDeleted(event: StorageEvent): Promise<void> {
  const d = event?.data;
  if (!d?.bucket || !d.name) return;
  await countStorageDelete(d.bucket, d.name, eventTime(event), d.generation);
}
