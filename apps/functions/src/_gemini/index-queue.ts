import { GeminiIndexQueueCollection, GeminiIndexQueueDoc } from '@okr/shared-models';
import { DateFormat } from '@okr/shared-util-core';
import { logger } from 'firebase-functions/v2';
import { DocumentReference, Transaction, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { createHash } from 'crypto';
import { geminiApiKey, indexStorageFile, removeFromFileStore } from '../rag/file-store';
import { fitsRagIndex } from '../rag/rag-config.util';
import { errorInfo } from '../rag/index-replace';
import { geminiClient } from './client';
import { isGeminiBlocked, isGeminiRefusal } from './ask';
import { readAiConsent, uploaderOf } from './consent';
import { firestoreGeminiStore } from './store';
import { monthKey } from '../_gateway/quota';
import { utcStamp } from './usage.util';

/** Documents indexed per night; the rest waits for the next one. */
const MAX_PER_NIGHT = 50;

/**
 * The queue shares the nightly slot (540 s) with postVersandReconcile after it, so it stops starting entries after
 * 120 s, like RECONCILE_BUDGET_MS there. One request that hangs is cut after 60 s, so the worst case is 120 + 60 s.
 */
export const QUEUE_BUDGET_MS = 120_000;
export const ENTRY_LIMIT_MS = 60_000;

export interface QueueClock {
  now: () => number;
  entryLimitMs: number;
}

class EntryTimeout extends Error {
  constructor() {
    super('index queue: entry took too long');
  }
}

/** Gives up waiting after `ms`; the work itself cannot be stopped and may still finish later. */
function withLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EntryTimeout()), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

export interface QueueEntry extends GeminiIndexQueueDoc {
  id: string;
}

export interface QueueDeps {
  isBlocked(): Promise<boolean>;
  list(limit: number): Promise<QueueEntry[]>;
  exists(path: string): Promise<boolean>;
  /** The uploader of the file agrees to Google AI now; throws when that cannot be read. */
  hasConsent(path: string): Promise<boolean>;
  index(e: QueueEntry): Promise<void>;
  /** Takes the document out of the index again (the file went while it was indexed). */
  unindex(e: QueueEntry): Promise<void>;
  /** Deletes the entry only if its `queuedAt` is unchanged. */
  remove(e: QueueEntry): Promise<void>;
  /** Sets `queuedAt` to now, to the back of the queue, only if it is unchanged. */
  moveToBack(e: QueueEntry): Promise<void>;
}

/** A storage path is no valid document id (slashes): a hash of it is, and the same path always queues once. */
export function queueId(storagePath: string): string {
  return createHash('sha256').update(storagePath).digest('hex');
}

/** Counts the indexed document; a failure here is logged and must not make the indexed document fail or be indexed again. */
export async function recordIndexed(): Promise<void> {
  try {
    await firestoreGeminiStore.record(monthKey(Date.now()), { kind: 'indexed' });
  } catch (err) {
    logger.error('gemini indexed count not recorded', { error: (err as Error).message });
  }
}

export async function enqueueIndex(storagePath: string, contentType: string, tenantId: string): Promise<void> {
  const doc: GeminiIndexQueueDoc = { storagePath, contentType, tenantId, queuedAt: utcStamp(Date.now(), DateFormat.StoreDateTime) };
  await getFirestore().collection(GeminiIndexQueueCollection).doc(queueId(storagePath)).set(doc);
}

export async function removeQueueEntry(storagePath: string): Promise<void> {
  await getFirestore().collection(GeminiIndexQueueCollection).doc(queueId(storagePath)).delete();
}

export function makeRunGeminiIndexQueue(deps: QueueDeps, clock: Partial<QueueClock> = {}): () => Promise<void> {
  const now = clock.now ?? Date.now;
  const entryLimitMs = clock.entryLimitMs ?? ENTRY_LIMIT_MS;
  return async () => {
    if (await deps.isBlocked()) return;
    const startedAt = now();
    const entries = await deps.list(MAX_PER_NIGHT);
    for (const [position, entry] of entries.entries()) {
      if (now() - startedAt >= QUEUE_BUDGET_MS) {
        logger.warn('gemini index queue: time budget used up, the rest waits for the next night', { left: entries.length - position });
        return;
      }
      try {
        await withLimit(indexOne(deps, entry), entryLimitMs);
      } catch (err) {
        logger.error('gemini index queue: entry failed', { id: entry.id, ...errorInfo(err) });
        // Google refused the key: every other entry would fail the same way. Entries stay where they are.
        if (isGeminiRefusal(err)) return;
        // Behind the newer ones, so an entry that always fails or hangs cannot hold them back. A late upload of a hung
        // entry is cleaned up by the next run: makeReplaceIndexed lists the copies before it uploads and removes them after.
        await deps.moveToBack(entry).catch((e) => logger.error('gemini index queue: entry not moved', { id: entry.id, ...errorInfo(e) }));
      }
    }
  };
}

async function indexOne(deps: QueueDeps, entry: QueueEntry): Promise<void> {
  // The consent is read now, not when the file was queued: it may have been withdrawn since.
  if (!(await deps.exists(entry.storagePath)) || !(await deps.hasConsent(entry.storagePath))) {
    // An older indexed version of the file must not stay answerable; a failing unindex keeps the entry for the next night.
    await deps.unindex(entry);
    await deps.remove(entry);
    return;
  }
  await deps.index(entry);
  if (!(await deps.exists(entry.storagePath))) await deps.unindex(entry);
  await deps.remove(entry);
}

async function ifUnchanged(entry: QueueEntry, change: (ref: DocumentReference) => (tx: Transaction) => void): Promise<void> {
  const ref = getFirestore().collection(GeminiIndexQueueCollection).doc(entry.id);
  await getFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && (snap.data() as GeminiIndexQueueDoc).queuedAt === entry.queuedAt) change(ref)(tx);
  });
}

export const runGeminiIndexQueue = makeRunGeminiIndexQueue({
  isBlocked: () => isGeminiBlocked(),
  async list(limit) {
    const snap = await getFirestore().collection(GeminiIndexQueueCollection).orderBy('queuedAt').limit(limit).get();
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as GeminiIndexQueueDoc) }));
  },
  async exists(path) {
    const [exists] = await getStorage().bucket().file(path).exists();
    return exists;
  },
  async hasConsent(path) {
    const [metadata] = await getStorage().bucket().file(path).getMetadata();
    // Too large counts like no consent: not indexed, older copies and the entry go.
    return fitsRagIndex(metadata.size) && readAiConsent(uploaderOf(metadata.metadata));
  },
  async index(entry) {
    await indexStorageFile(geminiClient(geminiApiKey.value()), getStorage().bucket().name, entry.storagePath, entry.contentType, entry.tenantId);
    await recordIndexed();
  },
  unindex: (entry) => removeFromFileStore(geminiClient(geminiApiKey.value()), entry.storagePath, entry.tenantId),
  remove: (entry) => ifUnchanged(entry, (ref) => (tx) => void tx.delete(ref)),
  moveToBack: (entry) =>
    ifUnchanged(entry, (ref) => (tx) => void tx.update(ref, { queuedAt: utcStamp(Date.now(), DateFormat.StoreDateTime) })),
});
