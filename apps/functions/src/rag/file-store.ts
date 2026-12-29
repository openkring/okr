import { HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import type { GoogleGenAI } from '@google/genai';
import * as admin from 'firebase-admin';
import * as fs from 'fs/promises';
import * as path from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { readAiConsent, uploaderOf } from '../_gemini/consent';
import { errorInfo, isCopyOf, makeReplaceIndexed } from './index-replace';
import { fitsRagIndex, ragStoreName, SCOPE_METADATA_KEY, scopeFromPath } from './rag-config.util';

export const geminiApiKey = defineSecret('GEMINI_API_KEY');

/**
 * Resource name of an existing file search store, by display name, or null if there is
 * none. Read paths use this rather than `getOrCreateFileStore`: a query must never mint
 * a store as a side effect.
 */
export async function findFileStore(ai: GoogleGenAI, storeName: string): Promise<string | null> {
    for await (const store of await ai.fileSearchStores.list()) {
        if (store.displayName === storeName && store.name) {
            return store.name;
        }
    }
    return null;
}

/**
 * Gets the resource name of an existing file search store by display name,
 * or creates one if it doesn't exist.
 * Returns the store resource name.
 */
export async function getOrCreateFileStore(ai: GoogleGenAI, storeName: string): Promise<string> {
    logger.info(`getOrCreateFileStore: looking up store "${storeName}"`);

    const existing = await findFileStore(ai, storeName);
    if (existing) return existing;

    logger.info(`getOrCreateFileStore: creating new store "${storeName}"`);
    const created = await ai.fileSearchStores.create({
        config: { displayName: storeName },
    });
    if (!created.name) {
        throw new HttpsError('internal', `Store "${storeName}" was created but returned no resource name`);
    }
    return created.name;
}

/**
 * Resource names of the copies of a file in the store: same display name AND same scope
 * (no metadata = no scope). A same-named file in another folder is another document.
 */
async function findStoreCopies(ai: GoogleGenAI, storeResourceName: string, objectName: string): Promise<string[]> {
    const names: string[] = [];
    for await (const doc of await ai.fileSearchStores.documents.list({ parent: storeResourceName })) {
        if (doc.name && isCopyOf(doc, objectName)) names.push(doc.name);
    }
    return names;
}

/** `force` also deletes the document's chunks. */
async function deleteStoreCopy(ai: GoogleGenAI, name: string): Promise<void> {
    await ai.fileSearchStores.documents.delete({ name, config: { force: true } });
}

/**
 * Download a file from Firebase Storage to a temp path and index it in the RAG File Search store.
 */
export async function indexStorageFile(
    ai: GoogleGenAI,
    bucketName: string,
    objectName: string,
    contentType: string,
    tenantId: string,
): Promise<void> {
    const storeName = ragStoreName(tenantId);
    const storeResourceName = await getOrCreateFileStore(ai, storeName);

    const bucket = admin.storage().bucket(bucketName);
    // The callers checked size and consent of the version they saw. Both are checked again here and pinned to that
    // generation: a file replaced meanwhile, perhaps by someone without consent, is never sent to Google unchecked.
    // The replacement sends its own event.
    const [metadata] = await bucket.file(objectName).getMetadata();
    if (!fitsRagIndex(metadata)) throw new Error('file is too large to index');
    if (!(await readAiConsent(uploaderOf(metadata.metadata)))) throw new Error('no AI consent of the uploader');
    const file = bucket.file(objectName, { generation: metadata.generation });
    const tempFilePath = path.join(tmpdir(), `${randomUUID()}-${path.basename(objectName)}`);

    try {
        await file.download({ destination: tempFilePath, decompress: false });

        // Index the folder path as `scope` metadata so a section can restrict retrieval via
        // RagConfig.documentScope. Files uploaded flat into rag/ carry no scope and are
        // therefore only reachable by an unscoped section — which is every section today.
        const scope = scopeFromPath(objectName);

        await makeReplaceIndexed({
            listCopies: () => findStoreCopies(ai, storeResourceName, objectName),
            upload: async () => {
                await ai.fileSearchStores.uploadToFileSearchStore({
                    fileSearchStoreName: storeResourceName,
                    file: tempFilePath,
                    config: {
                        displayName: path.basename(objectName),
                        mimeType: contentType || 'application/octet-stream',
                        ...(scope !== '' ? { customMetadata: [{ key: SCOPE_METADATA_KEY, stringValue: scope }] } : {}),
                    },
                });
            },
            removeCopy: (name) => deleteStoreCopy(ai, name),
        })();

        logger.info(`indexStorageFile: indexed "${objectName}" into store "${storeName}"`);
    } finally {
        await fs.unlink(tempFilePath).catch(() => undefined);
    }
}

/**
 * Remove every copy of a file (same display name and scope) from the RAG File Search store.
 */
export async function removeFromFileStore(
    ai: GoogleGenAI,
    objectName: string,
    tenantId: string,
): Promise<void> {
    const storeName = ragStoreName(tenantId);
    const storeResourceName = await findFileStore(ai, storeName);
    if (!storeResourceName) {
        logger.warn(`removeFromFileStore: store "${storeName}" not found, skipping`);
        return;
    }

    const copies = await findStoreCopies(ai, storeResourceName, objectName);
    if (copies.length === 0) {
        logger.warn(`removeFromFileStore: file "${path.basename(objectName)}" not found in store "${storeName}"`);
        return;
    }
    let failure: unknown;
    for (const name of copies) {
        try {
            await deleteStoreCopy(ai, name);
        } catch (err) {
            logger.error('removeFromFileStore: copy not removed', { name, ...errorInfo(err) });
            failure ??= err;
        }
    }
    if (failure) throw failure;
}
