import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { ToastController } from '@ionic/angular';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { of } from 'rxjs';
import { map } from 'rxjs/operators';

import { AppStore } from '@okr/shared-feature';
import { DocumentModel } from '@okr/shared-models';
import { I18nService, WITHOUT_AI_I18N_KEY } from '@okr/shared-i18n';
import { showToast } from '@okr/shared-util-angular';
import { isPdf, sanitizeFileName } from '@okr/shared-util-core';

import { ActivityService } from '@okr/activity-data-access';
import { UploadService } from '@okr/avatar-data-access';
import { DocumentService } from '@okr/content-document-data-access';
import { buildDocumentModel } from '@okr/content-document-util';
import { FolderService } from '@okr/content-folder-data-access';
import { SECTION_I18N_KEYS } from '@okr/cms-section-util';
import { activeFirebaseApp } from '@okr/shared-config';

const RAG_FOLDER_KEY = 'rag';
/** The PDF hint is long: the default toast is gone before it can be read. */
const PDF_WARNING_DURATION = 8000;

export interface RagMessage {
    role: 'user' | 'model';
    text: string;
}

export interface RagSource {
    title: string;
    uri: string;
    /** Firebase Storage download URL of the matching RAG document, if found. */
    url?: string;
}

export interface RagChatEntry {
    question: string;
    answer: string;
    sources: RagSource[];
}

export type RagState = {
    /**
     * Key of the section whose RagConfig drives the query. Replaces the former `storeName`:
     * the store is now derived server-side from the caller's tenant, and the model/prompt/
     * scope/token settings are read from this section document by the Cloud Function.
     */
    sectionKey: string;
    messages: RagMessage[];       // full history sent to the Cloud Function
    chatEntries: RagChatEntry[];  // display-friendly question/answer pairs
    isLoading: boolean;
    error: string | null;
};

const initialRagState: RagState = {
    sectionKey: '',
    messages: [],
    chatEntries: [],
    isLoading: false,
    error: null,
};

export const RagStore = signalStore(
    withState(initialRagState),
    withProps(() => ({
        appStore: inject(AppStore),
        activityService: inject(ActivityService),
        uploadService: inject(UploadService),
        documentService: inject(DocumentService),
        folderService: inject(FolderService),
        toastController: inject(ToastController),
        i18nService: inject(I18nService),
        i18n: inject(I18nService).translateAll(SECTION_I18N_KEYS)
    })),
    withProps((store) => ({
        // Real-time list of documents in the 'rag' folder.
        // Firestore only allows one array-contains per query and getSystemQuery already
        // uses one on 'tenants', so we filter by folderKey client-side.
        ragDocumentsResource: rxResource({
            params: () => ({ currentUser: store.appStore.currentUser() }),
            // `docs` is tenantRead-protected: gate on an authenticated user, or the read
            // fires unauthenticated during the auth-restore window → permission denied.
            stream: ({ params }) => {
                if (!params.currentUser) return of([]);
                return store.documentService.list('title', 'asc').pipe(
                    map(docs => docs.filter(d => d.folderKeys.includes(RAG_FOLDER_KEY))),
                );
            },
        }),
    })),
    withComputed((state) => ({
        currentUser: computed(() => state.appStore.currentUser()),
        hasHistory: computed(() => state.chatEntries().length > 0),
        ragDocuments: computed(() => state.ragDocumentsResource.value() ?? []),
    })),
    withMethods((store) => ({
        setSectionKey(sectionKey: string): void {
            patchState(store, { sectionKey });
        },

        reset(): void {
            patchState(store, { messages: [], chatEntries: [], error: null });
        },

        /**
         * Uploads the given files to tenant/{tenantId}/rag/, creates a
         * DocumentModel per file in the 'rag' folder, and persists them.
         * File picking is done in the component via a native <label>+<input>
         * so that Safari's isTrusted user-gesture check is satisfied.
         * An uploaded PDF stays welcome, the toast only points to the better format. It comes
         * after the upload because the upload modal would cover it.
         */
        async addDocument(files: File[]): Promise<void> {
            if (files.length === 0) return;
            const tenantId = store.appStore.env.tenantId;
            const currentUser = store.currentUser();
            const storagePath = `tenant/${tenantId}/rag`;

            await store.folderService.ensureGroupFolder(RAG_FOLDER_KEY, 'RAG', tenantId, currentUser ?? undefined);

            const uploads = files.map(file => ({ file, fullPath: `${storagePath}/${sanitizeFileName(file.name)}` }));
            const downloadUrls = await store.uploadService.uploadFiles(uploads, store.i18n.rag_upload());
            if (!downloadUrls) return;

            await Promise.all(files.map(async (file, i) => {
                const downloadUrl = downloadUrls[i];
                if (!downloadUrl) return;
                const document = await buildDocumentModel(file, tenantId, `${storagePath}/${sanitizeFileName(file.name)}`, downloadUrl, currentUser ?? undefined);
                document.folderKeys = [RAG_FOLDER_KEY];
                await store.documentService.create(document, currentUser ?? undefined);
            }));

            if (files.some((file, i) => downloadUrls[i] && isPdf(file.name))) {
                await showToast(store.toastController, store.i18n.rag_pdfWarning(), PDF_WARNING_DURATION);
            }
        },

        /**
         * Permanently delete a RAG document.
         * RAG documents are isolated (not shared across folders — see APPARCH.md), so:
         * 1. The file is deleted from Firebase Storage, which triggers the onObjectDeleted
         *    Cloud Function to de-index it from the Vertex AI RAG store automatically.
         * 2. The DocumentModel is hard-deleted from Firestore (not archived).
         */
        async deleteDocument(document: DocumentModel): Promise<void> {
            await store.documentService.hardDelete(document);
        },

        async query(question: string): Promise<void> {
            if (!question.trim() || store.isLoading()) return;

            patchState(store, { isLoading: true, error: null });

            try {
                const functions = getFunctions(activeFirebaseApp(), 'europe-west6');
                const queryRag = httpsCallable<
                    { sectionKey: string; question: string; history: RagMessage[] },
                    { answer: string; sources: RagSource[]; withoutAi?: boolean }
                >(functions, 'queryRag');

                const result = await queryRag({
                    sectionKey: store.sectionKey(),
                    question,
                    history: store.messages(),
                });

                const { withoutAi } = result.data;
                let { answer } = result.data;

                // Match each source to a RAG document by filename and attach its
                // Firebase Storage download URL. Deduplicate by URL so the same
                // document cited multiple times only appears once.
                const docs = store.ragDocuments();
                const seen = new Set<string>();
                const sources: RagSource[] = result.data.sources
                    .map(source => {
                        const fileName = source.title;
                        // the plain search (without Gemini) names the document by its path: that is exact, the file name is not
                        const match = docs.find(doc => !!source.uri && doc.fullPath === source.uri)
                            ?? docs.find(doc => doc.fullPath.split('/').pop() === fileName);
                        return match?.url ? { ...source, url: match.url } : source;
                    })
                    .filter(source => {
                        if (!source.url) return false;
                        if (seen.has(source.url)) return false;
                        seen.add(source.url);
                        return true;
                    });

                // The server found documents, but none is known here (list not loaded, or no file link): its
                // sentence «Diese Dokumente passen …» would point at nothing, so only the note stays.
                if (withoutAi === true && result.data.sources.length > 0 && sources.length === 0) {
                    answer = await store.i18nService.translateOnce(WITHOUT_AI_I18N_KEY);
                }

                void store.activityService.log('rag', 'ask', store.currentUser() ?? undefined, question);
                // An answer without Gemini is shown, but kept out of the history that goes to Gemini later:
                // neither it nor its question, so the user/model pairs stay whole.
                patchState(store, {
                    messages: withoutAi === true ? store.messages() : [
                        ...store.messages(),
                        { role: 'user', text: question },
                        { role: 'model', text: answer },
                    ],
                    chatEntries: [
                        ...store.chatEntries(),
                        { question, answer, sources },
                    ],
                    isLoading: false,
                });
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : 'An unexpected error occurred';
                patchState(store, { isLoading: false, error: message });
            }
        },
    })),
);
