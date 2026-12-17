import { HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import type { GoogleGenAI } from '@google/genai';
import * as admin from 'firebase-admin';
import axios from 'axios';
import * as fs from 'fs/promises';
import * as path from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { ragStoreName, SCOPE_METADATA_KEY, scopeFromPath } from './rag-config.util';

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
    const file = bucket.file(objectName);
    const tempFilePath = path.join(tmpdir(), `${randomUUID()}-${path.basename(objectName)}`);

    try {
        await file.download({ destination: tempFilePath });

        // Index the folder path as `scope` metadata so a section can restrict retrieval via
        // RagConfig.documentScope. Files uploaded flat into rag/ carry no scope and are
        // therefore only reachable by an unscoped section — which is every section today.
        const scope = scopeFromPath(objectName);

        await ai.fileSearchStores.uploadToFileSearchStore({
            fileSearchStoreName: storeResourceName,
            file: tempFilePath,
            config: {
                displayName: path.basename(objectName),
                mimeType: contentType || 'application/octet-stream',
                ...(scope !== '' ? { customMetadata: [{ key: SCOPE_METADATA_KEY, stringValue: scope }] } : {}),
            },
        });

        logger.info(`indexStorageFile: indexed "${objectName}" into store "${storeName}"`);
    } finally {
        await fs.unlink(tempFilePath).catch(() => undefined);
    }
}

/**
 * Remove a file from the RAG File Search store by display name match.
 */
export async function removeFromFileStore(
    ai: GoogleGenAI,
    objectName: string,
    tenantId: string,
): Promise<void> {
    const storeName = ragStoreName(tenantId);
    const displayName = path.basename(objectName);

    const storeResourceName = await findFileStore(ai, storeName);
    if (!storeResourceName) {
        logger.warn(`removeFromFileStore: store "${storeName}" not found, skipping`);
        return;
    }

    // List documents in the store and delete the matching one via REST (SDK has no delete method)
    for await (const storeFile of await ai.fileSearchStores.documents.list({ parent: storeResourceName })) {
        if (storeFile.displayName === displayName && storeFile.name) {
            const apiKey = geminiApiKey.value();
            await axios.delete(
                `https://generativelanguage.googleapis.com/v1beta/${storeFile.name}?key=${apiKey}`,
            );
            logger.info(`removeFromFileStore: removed "${displayName}" from store "${storeName}"`);
            return;
        }
    }

    logger.warn(`removeFromFileStore: file "${displayName}" not found in store "${storeName}"`);
}
