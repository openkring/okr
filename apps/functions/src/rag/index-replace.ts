import { logger } from 'firebase-functions/v2';
import { SCOPE_METADATA_KEY, scopeFromPath } from './rag-config.util';

/** A store document is a copy of the file when display name AND scope match (no metadata = no scope). */
export function isCopyOf(
    doc: { displayName?: string; customMetadata?: { key?: string; stringValue?: string }[] },
    objectName: string,
): boolean {
    if (doc.displayName !== objectName.split('/').pop()) return false;
    const docScope = (doc.customMetadata ?? []).find((m) => m.key === SCOPE_METADATA_KEY)?.stringValue ?? '';
    return docScope === scopeFromPath(objectName);
}

/** What is safe to log about an error: never the error object, an AxiosError carries the request URL (and key). */
export function errorInfo(err: unknown): { message: string; status?: unknown } {
    const e = err as { message?: unknown; status?: unknown } | undefined;
    return { message: String(e?.message ?? err), ...(e?.status !== undefined ? { status: e.status } : {}) };
}

/** Replacing a document: the old copies go only after the upload succeeded, so a failed upload keeps the old one. */
export interface ReplaceDeps {
    listCopies(): Promise<string[]>;
    upload(): Promise<void>;
    removeCopy(name: string): Promise<void>;
}

export function makeReplaceIndexed(deps: ReplaceDeps): () => Promise<void> {
    return async () => {
        const old = await deps.listCopies();
        await deps.upload();
        for (const name of old) {
            try {
                await deps.removeCopy(name);
            } catch (err) {
                logger.error('rag: old index copy not removed', { name, ...errorInfo(err) });
            }
        }
    };
}

/**
 * Storage sends FINALIZE for the new and DELETE for the old version of an overwritten object, in no set order.
 * A path that still holds a file is an overwrite: the delete does nothing.
 */
export interface DeletedDeps {
    fileExists(): Promise<boolean>;
    removeQueueEntry(): Promise<void>;
    removeCopies(): Promise<void>;
}

export function makeHandleDeleted(deps: DeletedDeps): () => Promise<void> {
    return async () => {
        try {
            if (await deps.fileExists()) return;
        } catch (err) {
            logger.error('rag: could not tell whether the file still exists, left as is', errorInfo(err));
            return;
        }
        try {
            await deps.removeQueueEntry();
        } catch (err) {
            logger.error('rag: queue entry not removed', errorInfo(err));
        }
        try {
            await deps.removeCopies();
        } catch (err) {
            logger.error('rag: index copies not removed', errorInfo(err));
        }
    };
}

export interface CreatedDeps {
    /** False: the file is too large to index. Asked first, it costs nothing. */
    fits(): boolean;
    /** The uploader agreed to Google AI; throws when their answer cannot be read. */
    hasConsent(): Promise<boolean>;
    /** Removes older indexed copies of the same file. */
    removeCopies(): Promise<void>;
    isBlocked(): Promise<boolean>;
    enqueue(): Promise<void>;
    index(): Promise<void>;
    isRefusal(err: unknown): boolean;
    recordIndexed(): Promise<void>;
    removeQueueEntry(): Promise<void>;
}

export function makeHandleCreated(deps: CreatedDeps): () => Promise<void> {
    return async () => {
        try {
            const fits = deps.fits();
            if (!fits) logger.warn('rag: file too large, not indexed');
            let consent = false;
            try {
                consent = fits && (await deps.hasConsent());
            } catch (err) {
                // The night job asks again.
                logger.error('rag: consent unreadable, queued', errorInfo(err));
                await deps.enqueue();
                return;
            }
            if (!consent) {
                // Not indexed and not queued. An overwritten file: neither may the old copy answer, nor the queue index the new one.
                await deps.removeQueueEntry().catch((err) => logger.error('rag: queue entry not removed', errorInfo(err)));
                try {
                    await deps.removeCopies();
                } catch (err) {
                    // The night job may not index it either (no consent, or too large), and tries the removal until it succeeds.
                    logger.error('rag: old index copies not removed, queued', errorInfo(err));
                    await deps.enqueue();
                }
                return;
            }
            if (await deps.isBlocked()) {
                await deps.enqueue();
                return;
            }
            try {
                await deps.index();
            } catch (err) {
                if (!deps.isRefusal(err)) throw err;
                await deps.enqueue();
                return;
            }
            await deps.recordIndexed();
            // Otherwise the night job indexes the same file again.
            await deps.removeQueueEntry().catch((err) => logger.error('rag: queue entry not removed', errorInfo(err)));
        } catch (err) {
            logger.error('rag: failed to index', errorInfo(err));
        }
    };
}
