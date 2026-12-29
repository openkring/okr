import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import type { StorageEvent } from 'firebase-functions/v2/storage';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { makeHandleCreated, makeHandleDeleted } from './index-replace';
import { checkAdminRole, checkAppCheckToken, checkAuthentication, checkStringField, getCallerTenantId } from '@okr/shared-util-functions';
import { checkWindowQuota, getMonthlyCount, incrementMonthlyCount } from '../_gateway/quota';
import { AppConfigCollection, DocumentCollection, SectionCollection } from '@okr/shared-models';
import { askGemini, geminiClient, isGeminiBlocked, isGeminiRefusal, mayUseAi, readAiConsent, recordGeminiRefusal, uploaderOf } from '../_gemini';
import { enqueueIndex, recordIndexed, removeQueueEntry } from '../_gemini/index-queue';
import { SearchableDoc, WITHOUT_AI_FOUND, WITHOUT_AI_NONE, WITHOUT_CONSENT_FOUND, WITHOUT_CONSENT_NONE, docsInScope, searchDocuments, withoutFallbackTurns } from './document-search.util';
import { findFileStore, geminiApiKey, getOrCreateFileStore, indexStorageFile, removeFromFileStore } from './file-store';
import {
    defaultSystemPrompt,
    fitsRagIndex,
    normalizeScope,
    ragStoreName,
    resolveMaxOutputTokens,
    resolveModel,
    scopeMetadataFilter,
    tenantIdFromPath,
} from './rag-config.util';

import { onSecureCall } from '../_shared/secure-call';
// --------------------------------- Storage triggers ---------------------------------

/**
 * Automatically index a file into the RAG store when it is uploaded to
 * tenant/{tenantId}/rag/{fileName} in Firebase Storage.
 */
export async function handleRagFileCreated(event: StorageEvent): Promise<void> {
    const objectName = event.data.name;
    const bucketName = event.data.bucket;
    const contentType = event.data.contentType ?? 'application/octet-stream';

    const tenantId = tenantIdFromPath(objectName);
    if (!tenantId) {
        // Not a RAG path — ignore silently
        return;
    }

    logger.info(`onRagFileCreated: "${objectName}" (${contentType})`);

    await makeHandleCreated({
        fits: () => fitsRagIndex(event.data.size),
        hasConsent: () => readAiConsent(uploaderOf(event.data.metadata)),
        removeCopies: () => removeFromFileStore(geminiClient(geminiApiKey.value()), objectName, tenantId),
        // Counted as "without AI" nowhere: a queued upload is not a member's question.
        isBlocked: () => isGeminiBlocked(),
        enqueue: () => enqueueIndex(objectName, contentType, tenantId),
        index: () => indexStorageFile(geminiClient(geminiApiKey.value()), bucketName, objectName, contentType, tenantId),
        isRefusal: isGeminiRefusal,
        recordIndexed,
        removeQueueEntry: () => removeQueueEntry(objectName),
    })();
}

/**
 * Remove a file from the RAG store when it is deleted from
 * tenant/{tenantId}/rag/{fileName} in Firebase Storage.
 */
export async function handleRagFileDeleted(event: StorageEvent): Promise<void> {
    const objectName = event.data.name;

    const tenantId = tenantIdFromPath(objectName);
    if (!tenantId) return;

    logger.info(`onRagFileDeleted: "${objectName}"`);

    await makeHandleDeleted({
        fileExists: async () => (await getStorage().bucket(event.data.bucket).file(objectName).exists())[0],
        removeQueueEntry: () => removeQueueEntry(objectName),
        removeCopies: () => removeFromFileStore(geminiClient(geminiApiKey.value()), objectName, tenantId),
    })();
}

// --------------------------------- onCall functions ---------------------------------

/**
 * Ensures a RAG file search store exists for the caller's own tenant. Admin-only.
 *
 * Provisioning escape hatch: the storage trigger creates the store on the first upload,
 * so this only matters when an admin wants the store to exist beforehand. It takes no
 * store name — the name is derived from the caller's tenant, so an admin of tenant A
 * cannot reach into tenant B.
 */
export const getOrCreateStore = onSecureCall('getOrCreateStore',
    {
        region: 'europe-west6',
        enforceAppCheck: true,
        cors: true,
        secrets: [geminiApiKey],
    },
    async (request: CallableRequest<void>) => {
        const CF_NAME = 'getOrCreateStore';
        checkAppCheckToken(request as any, CF_NAME);
        await checkAdminRole(request as any, CF_NAME);
        const tenantId = await getCallerTenantId(request as any, CF_NAME);
        const ai = geminiClient(geminiApiKey.value());
        const name = await getOrCreateFileStore(ai, ragStoreName(tenantId));
        return { success: true, storeName: name };
    },
);

// ---------------------------------

export interface RagMessage {
    role: 'user' | 'model';
    text: string;
}

export interface RagRequest {
    /**
     * @deprecated Ignored. The store is derived server-side from the caller's tenant.
     * Kept in the shape only so the released client, which still sends the CMS-configured
     * `RagConfig.storeName`, keeps type-checking; drop it once no client sends it.
     */
    storeName?: string;
    /**
     * Key of the `sections` document whose `RagConfig` (model, systemPrompt, documentScope,
     * maxTokens) drives this query. The config is read server-side from Firestore, never
     * taken from the request: `systemPrompt` and `model` decide what the assistant does and
     * what it costs, so they must come from the admin-authored CMS document rather than
     * from whoever is typing in the chat box. Absent (pre-release client) → defaults.
     */
    sectionKey?: string;
    question: string;
    history?: RagMessage[];
}

/** The subset of `RagConfig` the callable applies, resolved and bounded. */
interface ResolvedRagConfig {
    model: string;
    systemPrompt: string;
    metadataFilter?: string;
    /** The section's scope, trimmed; what the fallback search compares document folders with. */
    documentScope?: string;
    maxOutputTokens?: number;
}

/**
 * Load the section's `RagConfig` and fold it into what the query actually uses. The section
 * must belong to the caller's tenant — otherwise a member could name another tenant's
 * section and read its prompt. An unknown/foreign/non-rag key degrades to the defaults
 * rather than failing: the chat keeps working, it just loses the tailoring.
 */
async function resolveConfig(tenantId: string, sectionKey: string | undefined): Promise<ResolvedRagConfig> {
    const db = getFirestore();
    const configSnap = await db.collection(AppConfigCollection).doc(tenantId).get();
    const tenantName = String(configSnap.data()?.['appName'] ?? tenantId);

    let properties: Record<string, unknown> = {};
    if (sectionKey) {
        const snap = await db.collection(SectionCollection).doc(sectionKey).get();
        const section = snap.data();
        const tenants = Array.isArray(section?.['tenants']) ? (section['tenants'] as string[]) : [];
        if (!section || section['type'] !== 'rag' || !tenants.includes(tenantId)) {
            logger.warn(`queryRag: section "${sectionKey}" is not a rag section of tenant ${tenantId} — using defaults`);
        } else {
            properties = (section['properties'] as Record<string, unknown>) ?? {};
        }
    }

    const systemPrompt = typeof properties['systemPrompt'] === 'string' && properties['systemPrompt'].trim() !== ''
        ? properties['systemPrompt']
        : defaultSystemPrompt(tenantName);

    return {
        model: resolveModel(properties['model']),
        systemPrompt,
        metadataFilter: scopeMetadataFilter(properties['documentScope']),
        documentScope: normalizeScope(properties['documentScope']),
        maxOutputTokens: resolveMaxOutputTokens(properties['maxTokens']),
    };
}

export interface RagSource {
    title: string;
    uri: string;
}

export interface RagResponse {
    answer: string;
    sources: RagSource[];
    /** Set when the answer came from a plain document search, without Gemini. Old clients ignore it. */
    withoutAi?: true;
}

/**
 * Answer a question by matching its words against the tenant's assistant documents. The candidates
 * come from Firestore for the caller's tenant, never from the request. Firestore allows one
 * array-contains per query, so the `rag` folder is filtered in memory.
 */
async function answerWithoutGemini(tenantId: string, question: string, scope: string | undefined, consent = true): Promise<RagResponse> {
    const snap = await getFirestore()
        .collection(DocumentCollection)
        .where('tenants', 'array-contains', tenantId)
        .where('isArchived', '==', false)
        .select('title', 'description', 'tags', 'fullPath', 'folderKeys')
        .get();
    const candidates = snap.docs
        .map((d) => d.data())
        .filter((d) => Array.isArray(d['folderKeys']) && d['folderKeys'].includes('rag')) as SearchableDoc[];
    const sources = searchDocuments(question, docsInScope(candidates, tenantId, scope));
    const [found, none] = consent ? [WITHOUT_AI_FOUND, WITHOUT_AI_NONE] : [WITHOUT_CONSENT_FOUND, WITHOUT_CONSENT_NONE];
    return { answer: sources.length > 0 ? found : none, sources, withoutAi: true };
}

/**
 * Queries the RAG store using Google File Search and returns an answer with citations.
 * Authenticated users only (no admin role required).
 *
 * The store is derived from the CALLER'S OWN tenant (`users/{uid}.tenants[0]`), never from
 * `request.data`. The callable used to pass the client's `storeName` straight through, so
 * any authenticated user could send another tenant's store name (`{tenantId}-rag` is
 * guessable) and read that tenant's indexed documents. Do not reintroduce a store or
 * tenant parameter here.
 */
/**
 * Quota layer (1.18, standalone). `rag` is NOT a `ProviderAdapter` retrofit: it goes through
 * the `@google/genai` SDK, not the axios wrapper, and caching a generated answer under a
 * hashed prompt buys nothing (queries are near-unique and non-deterministic). What the
 * gateway does give us is the part that matters here — the failure mode of an LLM call is a
 * BILL — so we reuse `_gateway/quota` directly: a per-caller sliding window plus a durable
 * per-provider monthly cap in the same `_apiQuota` collection every other provider uses.
 * No cache means no stale fallback: on a cap breach the only honest answer is to refuse.
 */
const RAG_PROVIDER_ID = 'rag-gemini';
/** Tighter than the gateway's 60/min default — a RAG turn costs orders of magnitude more. */
const RAG_WINDOW = { limit: 10, windowMs: 60_000 };
/** Upstream generateContent calls per month, all tenants. Our key → our bill. */
const RAG_MONTHLY_CAP = 5_000;

export const queryRag = onSecureCall('queryRag',
    {
        region: 'europe-west6',
        enforceAppCheck: true,
        cors: true,
        secrets: [geminiApiKey],
    },
    async (request: CallableRequest<RagRequest>): Promise<RagResponse> => {
        const CF_NAME = 'queryRag';
        checkAppCheckToken(request as any, CF_NAME);
        checkAuthentication(request as any, CF_NAME);
        const tenantId = await getCallerTenantId(request as any, CF_NAME);
        const storeName = ragStoreName(tenantId);
        const question = checkStringField(request as any, CF_NAME, 'question');
        const history: RagMessage[] = request.data.history ?? [];
        const config = await resolveConfig(tenantId, request.data.sectionKey);

        // Quota: per-caller window first (cheap, throws resource-exhausted), then the
        // monthly cap. Both before the SDK call — that is the one that costs money.
        const nowMs = Date.now();
        await checkWindowQuota(RAG_PROVIDER_ID, { tenantId, uid: request.auth?.uid ?? null, isAdmin: false }, RAG_WINDOW);
        const uid = request.auth?.uid;
        if (!(await mayUseAi(uid))) return answerWithoutGemini(tenantId, question, config.documentScope, false);
        // A block needs neither the monthly cap nor the store; the answer is a document search.
        if (await isGeminiBlocked({ tenantId, uid, feature: 'assistant' })) {
            return answerWithoutGemini(tenantId, question, config.documentScope);
        }
        if (await getMonthlyCount(RAG_PROVIDER_ID, nowMs) >= RAG_MONTHLY_CAP) {
            logger.warn(`${CF_NAME}: monthly cap reached`, { cap: RAG_MONTHLY_CAP });
            throw new HttpsError('resource-exhausted',
                'Das monatliche Kontingent für den Assistenten ist aufgebraucht. Bitte nächsten Monat wieder versuchen.');
        }

        try {
            const ai = geminiClient(geminiApiKey.value());
            // Look up only — a query must not create an (empty) store as a side effect.
            let storeResourceName: string | null;
            try {
                storeResourceName = await findFileStore(ai, storeName);
            } catch (error: any) {
                if (!isGeminiRefusal(error)) throw error;
                await recordGeminiRefusal({ tenantId, feature: 'assistant' });
                return answerWithoutGemini(tenantId, question, config.documentScope);
            }
            if (!storeResourceName) {
                logger.warn(`${CF_NAME}: no RAG store "${storeName}" for tenant ${tenantId}`);
                throw new HttpsError('failed-precondition',
                    'Für diesen Verein sind noch keine Dokumente hinterlegt.');
            }

            const contents = [
                ...withoutFallbackTurns(history).map(m => ({ role: m.role, parts: [{ text: m.text }] })),
                { role: 'user' as const, parts: [{ text: question }] },
            ];

            const result = await askGemini({
                tenantId,
                uid,
                feature: 'assistant',
                apiKey: geminiApiKey.value(),
                request: {
                    model: config.model,
                    contents,
                    config: {
                        systemInstruction: config.systemPrompt,
                        tools: [{
                            fileSearch: {
                                fileSearchStoreNames: [storeResourceName],
                                ...(config.metadataFilter ? { metadataFilter: config.metadataFilter } : {}),
                            },
                        }],
                        ...(config.maxOutputTokens ? { maxOutputTokens: config.maxOutputTokens } : {}),
                    },
                },
            });
            // Blocked between the check above and the call, or Google refused: same answer as a block.
            if (result.blocked) return answerWithoutGemini(tenantId, question, config.documentScope);
            const response = result.response;

            await incrementMonthlyCount(RAG_PROVIDER_ID, nowMs);

            const answer = response.text ?? '';
            const sources: RagSource[] = (response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [])
                .map((chunk: any) => ({
                    title: chunk.retrievedContext?.title ?? chunk.web?.title ?? '',
                    uri: chunk.retrievedContext?.uri ?? chunk.web?.uri ?? '',
                }))
                .filter((s: RagSource) => !!s.uri);

            return { answer, sources };
        } catch (error: any) {
            if (error instanceof HttpsError) throw error;   // keep the precise code/message
            logger.error(`${CF_NAME}: ERROR:`, error);
            throw new HttpsError('internal', `RAG query failed: ${error.message}`);
        }
    },
);
