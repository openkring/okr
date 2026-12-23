import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { marked } from 'marked';
import { IonButton, IonCard, IonCardContent, IonIcon, IonInput, IonItem, IonLabel, IonList, IonNote, IonSpinner, IonText } from '@ionic/angular';

import { OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { DocumentModel, RagConfig, SectionModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { hasRole } from '@okr/shared-util-core';
import { RAG_ACCEPT_ATTRIBUTE } from '@okr/shared-constants';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';

import { RagStore } from './rag-section.store';

@Component({
    selector: 'okr-rag-section',
    standalone: true,
    providers: [RagStore],
    styles: [`
        ion-card { padding: 0; margin: 0; border: 0; box-shadow: none !important; }
        .chat-list { display: flex; flex-direction: column; gap: 12px; padding: 8px 0; }
        .chat-entry { display: flex; flex-direction: column; gap: 6px; }
        .question-bubble {
            align-self: flex-end;
            background: var(--ion-color-primary);
            color: var(--ion-color-primary-contrast);
            border-radius: 16px 16px 4px 16px;
            padding: 8px 14px;
            max-width: 80%;
            font-size: 0.95rem;
        }
        .answer-bubble {
            align-self: flex-start;
            background: var(--ion-color-light);
            color: var(--ion-color-dark);
            border-radius: 16px 16px 16px 4px;
            padding: 8px 14px;
            max-width: 90%;
            font-size: 0.95rem;
        }
        .answer-bubble ::ng-deep p { margin: 0 0 0.5em; }
        .answer-bubble ::ng-deep p:last-child { margin-bottom: 0; }
        .answer-bubble ::ng-deep ul, .answer-bubble ::ng-deep ol { margin: 0.25em 0 0.5em 1.2em; padding: 0; }
        .answer-bubble ::ng-deep li { margin-bottom: 0.15em; }
        .answer-bubble ::ng-deep h1, .answer-bubble ::ng-deep h2, .answer-bubble ::ng-deep h3 { margin: 0.5em 0 0.25em; font-size: 1em; font-weight: 600; }
        .answer-bubble ::ng-deep code { background: rgba(0,0,0,0.08); border-radius: 3px; padding: 0 3px; font-family: monospace; font-size: 0.9em; }
        .answer-bubble ::ng-deep pre { background: rgba(0,0,0,0.08); border-radius: 6px; padding: 8px; overflow-x: auto; }
        .answer-bubble ::ng-deep pre code { background: none; padding: 0; }
        .answer-bubble ::ng-deep strong { font-weight: 600; }
        .answer-bubble ::ng-deep a { color: var(--ion-color-primary); }
        .sources { padding: 4px 14px 0; display: flex; flex-direction: column; gap: 2px; }
        .source-row { display: flex; align-items: center; gap: 4px; }
        .source-row a { font-size: 0.78rem; color: var(--ion-color-medium); display: flex; align-items: center; gap: 4px; text-decoration: none; flex: 1; }
        .source-row a:hover { text-decoration: underline; }
        .source-row .plain { font-size: 0.78rem; color: var(--ion-color-medium); display: flex; align-items: center; gap: 4px; flex: 1; }
        .source-row ion-icon { font-size: 0.9rem; flex-shrink: 0; }
        .source-row ion-button { --padding-start: 4px; --padding-end: 4px; margin: 0; }
        .file-pick-label { cursor: pointer; display: flex; align-items: center; color: var(--ion-color-primary); padding: 4px; }
        .toolbar {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 8px 0 4px;
        }
        .toolbar ion-input { flex: 1; }
        .error-text { font-size: 0.85rem; padding: 4px 0; }
    `],
    imports: [
        OptionalCardHeader, Spinner,
        IonCard, IonCardContent, IonInput, IonButton, IonIcon,
        IonItem, IonLabel, IonList, IonNote, IonSpinner, IonText,
        SvgIconPipe,
    ],
    template: `
        @if (section(); as section) {
            <ion-card>
                <okr-optional-card-header [intro]="section.intro" [introPosition]="section.introPosition" [title]="title()" [subTitle]="subTitle()" />
                <ion-card-content>

                    <div class="toolbar">
                        <!-- Search input -->
                        <ion-input
                            [value]="searchTerm()"
                            (ionInput)="searchTerm.set($event.detail.value ?? '')"
                            [placeholder]="placeholder()"
                            [disabled]="store.isLoading()"
                            (keyup.enter)="submit()"
                            fill="outline"
                            clearInput="true"
                        />

                        <!-- Submit -->
                        <ion-button
                            (click)="submit()"
                            [disabled]="!searchTerm().trim() || isLoading()"
                            fill="solid"
                            shape="round"
                        >
                            @if (isLoading()) {
                                <ion-spinner slot="icon-only" name="crescent" />
                            } @else {
                                <ion-icon slot="icon-only" src="{{ 'search' | svgIcon }}" />
                            }
                        </ion-button>

                        <!-- Clear chat history -->
                        @if (hasHistory()) {
                            <ion-button fill="clear" (click)="reset()">
                                <ion-icon slot="icon-only" src="{{ 'cancel' | svgIcon }}" />
                            </ion-button>
                        }

                        <!-- Add document (edit mode + contentAdmin only).
                             <label>+<input> bypasses Ionic's shadow-DOM re-dispatch
                             so Safari receives a trusted user gesture for the file dialog. -->
                        @if (editMode() && isContentAdmin()) {
                            @if (filePicker) {
                                <ion-button fill="clear" (click)="pickFiles()">
                                    <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}" />
                                </ion-button>
                            } @else {
                                <input id="rag-file-input" type="file" multiple
                                       [accept]="acceptMimeTypes"
                                       style="display:none"
                                       (change)="onFilesSelected($event)" />
                                <label for="rag-file-input" class="file-pick-label">
                                    <ion-icon src="{{ 'add-circle' | svgIcon }}" />
                                </label>
                            }
                        }
                    </div>

                    <!-- RAG document list (edit mode + contentAdmin only) -->
                    @if (editMode() && isContentAdmin() && documents().length > 0) {
                        <ion-list lines="inset">
                            @for (doc of documents(); track doc.okey) {
                                <ion-item>
                                    <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
                                    <ion-label>
                                        <p>{{ doc.title || doc.fullPath }}</p>
                                        <ion-note>{{ doc.mimeType }}</ion-note>
                                    </ion-label>
                                    <ion-button slot="end" fill="clear" color="danger" (click)="deleteDocument(doc)">
                                        <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
                                    </ion-button>
                                </ion-item>
                            }
                        </ion-list>
                    }

                    <!-- Query error -->
                    @if (error(); as err) {
                        <ion-text color="danger">
                            <p class="error-text">{{ err }}</p>
                        </ion-text>
                    }

                    <!-- Chat history (newest first) -->
                    @if (hasHistory()) {
                        <div class="chat-list">
                            @for (entry of reversedChatEntries(); track $index) {
                                <div class="chat-entry">
                                    <div class="question-bubble">{{ entry.question }}</div>
                                    <div class="answer-bubble" [innerHTML]="toHtml(entry.answer)"></div>
                                    @if (entry.sources.length > 0) {
                                        <div class="sources">
                                            @for (source of entry.sources; track source.uri) {
                                                <div class="source-row">
                                                    @if (source.url) {
                                                        <a [href]="source.url" target="_blank" rel="noopener">
                                                            <ion-icon src="{{ 'document' | svgIcon }}" />
                                                            {{ source.title }}
                                                        </a>
                                                        <ion-button fill="clear" size="small" (click)="downloadFile(source)">
                                                            <ion-icon slot="icon-only" src="{{ 'download' | svgIcon }}" />
                                                        </ion-button>
                                                    } @else {
                                                        <span class="plain">
                                                            <ion-icon src="{{ 'document' | svgIcon }}" />
                                                            {{ source.title }}
                                                        </span>
                                                    }
                                                </div>
                                            }
                                        </div>
                                    }
                                </div>
                            }
                        </div>
                    }
                </ion-card-content>
            </ion-card>
        } @else {
            <okr-spinner />
        }
    `,
})
export class RagSectionComponent {
    protected readonly store = inject(RagStore);

    // inputs
    public section = input<SectionModel>();
    public editMode = input<boolean>(false);

    // signals
    protected searchTerm = signal('');

    // computed
    protected placeholder = computed(() => this.store.i18n.rag_placeholder());
    protected isLoading = computed(() => this.store.isLoading());
    protected hasHistory = computed(() => this.store.hasHistory());
    protected documents = computed(() => this.store.ragDocuments());
    protected error = computed(() => this.store.error());
    protected readonly title = computed(() => this.section()?.title);
    protected readonly subTitle = computed(() => this.section()?.subTitle);
    protected readonly config = computed(() => this.section()?.properties as RagConfig | undefined);
    protected readonly sectionKey = computed(() => this.section()?.okey ?? '');
    protected readonly isContentAdmin = computed(() => hasRole('contentAdmin', this.store.currentUser()));
    protected readonly reversedChatEntries = computed(() => [...this.store.chatEntries()].reverse());

    // constants
    protected readonly acceptMimeTypes = RAG_ACCEPT_ATTRIBUTE;
    protected readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });

    // constructor
    constructor() {
        effect(() => {
            this.store.setSectionKey(this.sectionKey());
        });
    }

    // methods
    // Return the parsed markdown as a plain string and bind it via [innerHTML]
    // WITHOUT bypassing the sanitizer — Angular's DomSanitizer then strips any
    // scripts/event-handlers/javascript: URLs that could arrive via LLM or
    // document-injection in a RAG answer, while keeping markdown's safe formatting (M-1).
    protected toHtml(markdown: string): string {
        return marked.parse(markdown) as string;
    }

    protected async downloadFile(source: { title: string; url?: string }): Promise<void> {
        if (!source.url) return;
        const response = await fetch(source.url);
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = source.title;
        anchor.click();
        URL.revokeObjectURL(objectUrl);
    }

    /**
     * The RAG list takes uploads only: the onStorageFinalized rag handler indexes files under
     * tenant/{id}/rag/ (RagStore.addDocument), so a stored document cannot be linked, and its text
     * types leave no room for gallery or camera photos. No `await` before pickFiles(): Safari.
     */
    protected pickFiles(): void {
        void this.filePicker?.pickFiles({
            preset: 'document', multiple: true, sources: ['upload'], mimeTypes: RAG_ACCEPT_ATTRIBUTE.split(','),
        }).then((files) => this.store.addDocument(files))
            .catch((err) => console.error('RagSection.pickFiles: picking or adding files failed', err));
    }

    protected onFilesSelected(event: Event): void {
        const input = event.target as HTMLInputElement;
        const files = Array.from(input.files ?? []);
        input.value = ''; // reset so the same file can be picked again
        this.store.addDocument(files);
    }

    protected submit(): void {
        const term = this.searchTerm().trim();
        if (!term || this.store.isLoading()) return;
        this.searchTerm.set('');
        this.store.query(term);
    }

    protected reset(): void {
        this.store.reset();
    }

    protected async deleteDocument(doc: DocumentModel): Promise<void> {
        await this.store.deleteDocument(doc);
    }
}
