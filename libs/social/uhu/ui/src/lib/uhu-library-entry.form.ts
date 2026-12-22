import { Component, computed, effect, inject, input, linkedSignal, model, output, signal, untracked } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonLabel, IonNote, IonRow, IonSegment, IonSegmentButton, IonSpinner } from '@ionic/angular';

import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { UhuEntryKind, UhuEntryState, UhuLibraryEntryModel } from '@okr/shared-models';
import { Checkbox, CheckboxGroup, ErrorNote, StringSelect, TextareaInput, TextInput, TextInputI18n } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { RichTextInput } from '@okr/shared-ui-editor';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import {
  UHU_BODY_MAX, UHU_SUMMARY_MAX, UHU_TITLE_MAX, UHU_I18N_KEYS, UHU_VIDEO_EXTENSIONS, UHU_VIDEO_URL_MAX, UhuEntryStatus, checkUhuVideoFile, uhuEntryStatus, UhuI18n, uhuLibraryEntryValidations,
} from '@okr/social-uhu-util';

const LANGUAGES = ['de', 'fr', 'it', 'en', 'es'];

/**
 * A library entry (spec 1.188 §10): kind (guide or video), title, summary, topics, language, the guide body as rich text
 * or the video link, the Kring reuse opt-in and the choice «Entwurf» / «Zur Prüfung einreichen». A hidden entry is never edited
 * here (the feature layer does not open it), so `hidden` is not offered. No price: entries are free.
 */
@Component({
  selector: 'okr-uhu-library-entry-form',
  standalone: true,
  imports: [
    TextInput, TextareaInput, RichTextInput, Checkbox, CheckboxGroup, StringSelect, ErrorNote,
    IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonSegment, IonSegmentButton, IonLabel, IonNote, IonButton, IonIcon, IonSpinner, SvgIconPipe,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .segment-label { display: block; padding: 8px 0 4px; font-size: 0.85rem; color: var(--ion-color-medium); }
    .status { display: block; padding: 4px 0; }
    .status-text { display: block; margin-top: 2px; white-space: pre-line; overflow-wrap: anywhere; }
    .note { font-style: italic; }
    .upload { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 16px; }
    .upload-hint { display: block; padding: 0 16px 8px; }
    input[type='file'] { display: none; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <ion-label class="segment-label">{{ i18n().entry_kind_label() }}</ion-label>
                  <ion-segment [value]="kind()" [disabled]="isReadOnly()" (ionChange)="onKindChange($any($event).detail.value)">
                    <ion-segment-button value="guide">{{ i18n().entry_kind_guide() }}</ion-segment-button>
                    <ion-segment-button value="video">{{ i18n().entry_kind_video() }}</ion-segment-button>
                  </ion-segment>
                </ion-col>
                <ion-col size="12" size-md="6">
                  <ion-label class="segment-label">{{ i18n().entry_state_label() }}</ion-label>
                  <ion-segment [value]="state()" [disabled]="isReadOnly()" (ionChange)="onStateChange($any($event).detail.value)">
                    <ion-segment-button value="draft" [disabled]="storedStatus() === 'published'">{{ i18n().entry_state_draft() }}</ion-segment-button>
                    <ion-segment-button value="review">{{ i18n().entry_submit() }}</ion-segment-button>
                  </ion-segment>
                </ion-col>
              </ion-row>
              @if (storedStatus() === 'review') {
                <ion-row>
                  <ion-col size="12">
                    <ion-note class="status">
                      <strong>{{ i18n().entry_in_review() }}</strong>
                      <span class="status-text">{{ i18n().entry_in_review_hint() }}</span>
                    </ion-note>
                  </ion-col>
                </ion-row>
              } @else if (storedStatus() === 'rejected') {
                <ion-row>
                  <ion-col size="12">
                    <ion-note class="status" color="warning">
                      <strong>{{ i18n().entry_rejected() }}</strong>
                      <span class="status-text">{{ i18n().entry_rejected_hint() }}</span>
                      <span class="status-text note">{{ reviewNote() }}</span>
                    </ion-note>
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="titleI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                    [autofocus]="true" [maxLength]="titleLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="summaryI18n()" [value]="summary()" (valueChange)="onFieldChange('summary', $event)"
                    [errors]="summaryErrors()" [maxLength]="summaryLength" [rows]="3" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox-group [i18n]="{ name: 'topicKeys', label: i18n().profile_topics() }" [stringList]="topics()"
                    [labels]="topicLabels()" [selectedStrings]="topicKeys()" (selectedStringsChange)="onFieldChange('topicKeys', $event)"
                    [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="topicKeysErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="{ name: 'language', label: i18n().entry_language() }" [stringList]="languageList"
                    [labels]="languageLabels()" [selectedString]="language()" (selectedStringChange)="onFieldChange('language', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              @if (kind() === 'guide') {
                <ion-row>
                  <ion-col size="12">
                    <okr-rich-text-input [i18n]="bodyI18n()" [value]="body()" (valueChange)="onFieldChange('body', $event)"
                      [errors]="bodyErrors()" [maxLength]="bodyLength" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
              } @else {
                <ion-row>
                  <ion-col size="12">
                    <okr-text-input [i18n]="videoUrlI18n()" [value]="videoUrl()" (valueChange)="onFieldChange('videoUrl', $event)"
                      [maxLength]="videoUrlLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="videoUrlErrors()" />
                  </ion-col>
                </ion-row>
                <ion-row>
                  <ion-col size="12">
                    @if (!canUploadVideo()) {
                      <ion-note class="upload-hint">{{ i18n().entry_video_save_first() }}</ion-note>
                    } @else if (uploading()) {
                      <div class="upload"><ion-spinner name="dots" /> <span>{{ i18n().entry_video_uploading() }}</span></div>
                    } @else if (videoDocumentKey()) {
                      <div class="upload">
                        <ion-icon src="{{ 'checkmark' | svgIcon }}" color="success" />
                        <span>{{ i18n().entry_video_uploaded() }}</span>
                        @if (!isReadOnly()) {
                          <ion-button fill="outline" size="small" (click)="removeVideo()">{{ i18n().entry_video_remove() }}</ion-button>
                        }
                      </div>
                    } @else if (!isReadOnly()) {
                      <div class="upload">
                        <ion-button fill="outline" size="small" (click)="onChooseVideo(fileInput)">
                          <ion-icon slot="start" src="{{ 'upload' | svgIcon }}" />
                          {{ i18n().entry_video_upload() }}
                        </ion-button>
                      </div>
                      <ion-note class="upload-hint">{{ i18n().entry_video_upload_hint() }}</ion-note>
                    }
                    <input #fileInput type="file" [accept]="videoAccept" (change)="onVideoPicked($event)" />
                    @if (videoFailed() && !uploading()) {
                      <ion-note class="upload-hint" color="danger">{{ i18n().entry_video_upload_failed() }}</ion-note>
                    }
                    <okr-error-note [errors]="uploadErrors()" />
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="{ name: 'allowKringReuse', label: i18n().entry_reuse(), helper: '' }" [checked]="allowKringReuse()"
                    (checkedChange)="onFieldChange('allowKringReuse', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuLibraryEntryForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuLibraryEntryModel>();
  /** topic keys and their labels (parallel arrays) the author can choose from */
  public readonly topics = input<string[]>([]);
  public readonly topicLabels = input<string[]>([]);
  public readonly readOnly = input(false);
  public readonly showForm = input(true);
  /** true only for a saved entry: the upload needs the entry's key */
  public readonly canUploadVideo = input(false);
  /** uploads the picked file and resolves with the stored path, or undefined when it failed (the feature layer reports it) */
  public readonly uploadVideo = input<((file: File) => Promise<string | undefined>) | undefined>();
  /** set by the feature layer when the last upload failed */
  public readonly videoFailed = input(false);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly entryForm = form(this.formData, (path) => validateVestTree(path, uhuLibraryEntryValidations as any));
  private readonly validationResult = vestErrors(this.entryForm);

  constructor() {
    // no save while a video is still uploading: the modal could close and orphan the file
    effect(() => this.valid.emit(this.entryForm().valid() && !this.uploading()));
  }

  /** kept in step with the caps the Vest suite enforces */
  protected readonly titleLength = UHU_TITLE_MAX;
  protected readonly summaryLength = UHU_SUMMARY_MAX;
  protected readonly bodyLength = UHU_BODY_MAX;
  protected readonly videoUrlLength = UHU_VIDEO_URL_MAX;
  private readonly picker = inject(FILE_SOURCE_PICKER, { optional: true });
  protected readonly languageList = LANGUAGES;
  protected readonly videoAccept = [...UHU_VIDEO_EXTENSIONS.map((e) => '.' + e), 'video/mp4', 'video/quicktime', 'video/webm'].join(',');
  protected readonly uploading = signal(false);
  /** the picked file was refused before any upload: 'type' or 'size' */
  private readonly fileProblem = signal<'type' | 'size' | undefined>(undefined);
  protected readonly uploadErrors = computed(() => {
    const p = this.fileProblem();
    if (p === 'type') return [UHU_I18N_KEYS.validation_video_type];
    if (p === 'size') return [UHU_I18N_KEYS.validation_video_size];
    return [];
  });

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly kind = computed<UhuEntryKind>(() => this.formData()?.kind ?? 'guide');
  /**
   * The author chooses «Entwurf» or «Zur Prüfung einreichen» (spec 1.188 Q4): only a moderator publishes. A published
   * entry shows as `review`, because a content edit sends it back to review (the service saves it so); «Entwurf» is
   * disabled for it, as the service would send it to review anyway.
   */
  protected readonly state = computed<UhuEntryState>(() => (this.formData()?.state === 'draft' ? 'draft' : 'review'));
  /**
   * the status the entry had when the form opened («Wird geprüft», or «Zurückgegeben» with the moderator's note);
   * a fresh form (`showForm`) takes it again, a segment change in between does not
   */
  protected readonly storedStatus = linkedSignal<UhuEntryStatus>(() => {
    this.showForm();
    return untracked(() => uhuEntryStatus({ state: this.formData()?.state ?? 'draft', reviewNote: this.formData()?.reviewNote ?? '' }));
  });
  protected readonly reviewNote = computed(() => this.formData()?.reviewNote ?? '');
  protected readonly title = computed(() => this.formData()?.title ?? '');
  protected readonly summary = computed(() => this.formData()?.summary ?? '');
  protected readonly body = computed(() => this.formData()?.body ?? '');
  protected readonly videoUrl = computed(() => this.formData()?.videoUrl ?? '');
  protected readonly videoDocumentKey = computed(() => this.formData()?.videoDocumentKey ?? '');
  protected readonly topicKeys = computed(() => this.formData()?.topicKeys ?? []);
  protected readonly language = computed(() => this.formData()?.language ?? 'de');
  protected readonly allowKringReuse = computed(() => this.formData()?.allowKringReuse ?? false);

  protected readonly languageLabels = computed(() => [
    this.i18n().language_de(), this.i18n().language_fr(), this.i18n().language_it(), this.i18n().language_en(), this.i18n().language_es(),
  ]);

  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly summaryErrors = computed(() => this.validationResult().getErrors('summary'));
  protected readonly topicKeysErrors = computed(() => this.validationResult().getErrors('topicKeys'));
  protected readonly bodyErrors = computed(() => this.validationResult().getErrors('body'));
  protected readonly videoUrlErrors = computed(() => this.validationResult().getErrors('videoUrl'));

  protected readonly titleI18n = computed(() => ({ name: 'title', label: this.i18n().entry_title(), placeholder: '', helper: '' } as TextInputI18n));
  protected readonly summaryI18n = computed(() => ({ name: 'summary', label: this.i18n().entry_summary(), placeholder: '' }));
  protected readonly bodyI18n = computed(() => ({ name: 'body', label: this.i18n().entry_body(), placeholder: '' }));
  protected readonly videoUrlI18n = computed(() => ({ name: 'videoUrl', label: this.i18n().entry_video_url(), placeholder: '', helper: '' } as TextInputI18n));

  protected onFieldChange(fieldName: keyof UhuLibraryEntryModel, fieldValue: string | string[] | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  /** Opens the app's file-source picker (video: upload and gallery); without a picker the native input opens. */
  protected async onChooseVideo(fallback: HTMLInputElement): Promise<void> {
    if (!this.picker) {
      fallback.click();
      return;
    }
    const [file] = await this.picker.pickFiles({ preset: 'video', multiple: false, mimeTypes: this.videoAccept.split(',') });
    if (file) await this.uploadPickedVideo(file);
  }

  protected async onVideoPicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // the same file can be picked again after a failure
    if (file) await this.uploadPickedVideo(file);
  }

  private async uploadPickedVideo(file: File): Promise<void> {
    const upload = this.uploadVideo();
    if (!upload) return;
    const check = checkUhuVideoFile(file);
    this.fileProblem.set(check === 'ok' ? undefined : check);
    if (check !== 'ok') return;
    this.uploading.set(true);
    try {
      const path = await upload(file);
      if (path) {
        this.onFieldChange('videoDocumentKey', path);
        this.onFieldChange('videoUrl', '');
      }
    } finally {
      this.uploading.set(false);
    }
  }

  protected removeVideo(): void {
    this.fileProblem.set(undefined);
    this.onFieldChange('videoDocumentKey', '');
  }

  protected onKindChange(kind: UhuEntryKind): void {
    if (kind === 'guide' || kind === 'video') this.onFieldChange('kind', kind);
  }

  protected onStateChange(state: UhuEntryState): void {
    if (state === 'draft' || state === 'review') this.onFieldChange('state', state);
  }
}
