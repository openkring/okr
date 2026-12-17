import { GeminiIndexQueueCollection, GeminiIndexQueueDoc } from '@okr/shared-models';
import { DateFormat } from '@okr/shared-util-core';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { createHash } from 'crypto';
import { geminiApiKey, indexStorageFile } from '../rag/file-store';
import { geminiClient } from './client';
import { isGeminiBlocked } from './ask';
import { firestoreGeminiStore } from './store';
import { monthKey } from '../_gateway/quota';
import { utcStamp } from './usage.util';

/** Documents indexed per night; the rest waits for the next one. */
const MAX_PER_NIGHT = 50;

export interface QueueEntry extends GeminiIndexQueueDoc {
  id: string;
}

export interface QueueDeps {
  isBlocked(): Promise<boolean>;
  list(limit: number): Promise<QueueEntry[]>;
  exists(path: string): Promise<boolean>;
  index(e: QueueEntry): Promise<void>;
  remove(id: string): Promise<void>;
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
    logger.error('gemini indexed count not recorded', { message: (err as Error).message });
  }
}

export async function enqueueIndex(storagePath: string, contentType: string, tenantId: string): Promise<void> {
  const doc: GeminiIndexQueueDoc = { storagePath, contentType, tenantId, queuedAt: utcStamp(Date.now(), DateFormat.StoreDateTime) };
  await getFirestore().collection(GeminiIndexQueueCollection).doc(queueId(storagePath)).set(doc);
}

export async function removeQueueEntry(storagePath: string): Promise<void> {
  await getFirestore().collection(GeminiIndexQueueCollection).doc(queueId(storagePath)).delete();
}

export function makeRunGeminiIndexQueue(deps: QueueDeps): () => Promise<void> {
  return async () => {
    if (await deps.isBlocked()) return;
    const entries = await deps.list(MAX_PER_NIGHT);
    for (const entry of entries) {
      try {
        if (await deps.exists(entry.storagePath)) await deps.index(entry);
        await deps.remove(entry.id);
      } catch (err) {
        logger.error('gemini index queue: entry failed, kept for the next night', { id: entry.id, message: (err as Error).message });
      }
    }
  };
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
  async index(entry) {
    await indexStorageFile(geminiClient(geminiApiKey.value()), getStorage().bucket().name, entry.storagePath, entry.contentType, entry.tenantId);
    await recordIndexed();
  },
  remove: async (id) => {
    await getFirestore().collection(GeminiIndexQueueCollection).doc(id).delete();
  },
});
