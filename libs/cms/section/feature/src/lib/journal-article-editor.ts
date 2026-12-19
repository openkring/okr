import { Component, computed, effect, inject, input, linkedSignal, model, output, signal, untracked, viewChild } from '@angular/core';
import { IonNote } from '@ionic/angular';

import { ArticleEditorSurface, changeSection, restore } from '@okr/cms-article-feature';
import { ArticleImagesConfiguration, JOURNAL_SECTION_PANEL_FIELDS, SectionPanel } from '@okr/cms-section-ui';
import {
  ARTICLE_EDITOR_I18N_KEYS, articleSectionValidations, createHistory, JOURNAL_PHOTOS_ID, JOURNAL_PROFILE, JOURNAL_TEXT_ID, journalArticleParts, journalArticleResult, journalArticleValue,
  journalPhotoErrors, missingPhotoUrl, restErrors, SECTION_I18N_KEYS, SECTION_IMAGE_PICKER, withDisplayUrls, withJournalPhotoChange, withSameBlocks,
  type ArticleEditorI18n, type EditorHistory, type EditorState, type SectionErrors, type SectionI18n,
} from '@okr/cms-section-util';
import { I18nService } from '@okr/shared-i18n';
import { isSameValue, type ArticleSection, type CategoryListModel, type ImageConfig, type ImageStyle, type SectionModel, type UserModel } from '@okr/shared-models';
import { ErrorNote } from '@okr/shared-ui';
import { imageAudienceOf, resolveImageStyle } from '@okr/shared-util-core';

import type { JournalEditContext } from './journal-edit-context';

/** the errors that the photo panel shows at a field */
const PHOTO_PANEL_FIELDS = ['images[', 'imageLayout'];

const stateOf = (section: ArticleSection): EditorState => ({ section: journalArticleParts(section), copiedFrom: {} });

/**
 * An article of the travel journal on the canvas of the article editor (spec 1.233 §10): the title, the photos on top and the text below,
 * both always there. The photos are chosen in the panel, with the journal's picker; nothing selected, or the text, shows the section.
 *
 * - It works on `opened`, the section as stored, in two parts (`journalArticleParts`). `formData` gets the fields back (`journalArticleValue`)
 *   with each step, and the opened section itself when nothing is changed, so that opening and closing offers nothing to save.
 * - The urls of the photos exist on this device only: `display` fills them for the canvas, and the history never holds one.
 * - The window around it saves; there is no draft, no teaser picture and no upload.
 */
@Component({
  selector: 'okr-journal-article-editor',
  standalone: true,
  imports: [ArticleEditorSurface, ArticleImagesConfiguration, ErrorNote, SectionPanel, IonNote],
  styles: [`
    :host { display: block; height: 100%; }
    .rest { padding: 0 16px; }
  `],
  template: `
    @let t = i18n;
    <okr-article-editor-surface [profile]="profile" [history]="history()" (historyChange)="onHistoryChange($event)" [openedIds]="openedIds" [errors]="canvasErrors()" [display]="display()"
      [uploads]="false" [onUpload]="noUpload" storagePath="" [currentUser]="currentUser()" [audience]="audience()" [i18n]="t">
      <ng-template #partPanel>
        <!-- errors that no field of this panel shows, so that a missing save banner is never unexplained -->
        @if (photoRest().length > 0) {
          <div class="rest">
            <ion-note>{{ t.article_editor_error_title() }}</ion-note>
            @for (error of photoRest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
          </div>
        }
        <okr-article-images-config [audience]="audience()" [images]="images()" (imagesChange)="setImages($event)" [imageStyle]="imageStyle()" (imageStyleChange)="setImageStyle($event)"
          [imageLayout]="imageLayout()" (imageLayoutChange)="setImageLayout($event)" [journalMode]="true" [emptyText]="t.journal_empty()" storagePath="" [currentUser]="currentUser()"
          [readOnly]="false" [i18n]="t" [errors]="errors()" />
      </ng-template>
      <ng-template #nothingSelected>
        <okr-section-panel [section]="section()" (sectionChange)="setSection($event)" [currentUser]="currentUser()" [roles]="roles()" [states]="states()" [i18n]="t" [errors]="errors()" [journalMode]="true">
          @if (sectionRest().length > 0) {
            <div class="rest" okrPanelErrors>
              <ion-note>{{ t.article_editor_error_title() }}</ion-note>
              @for (error of sectionRest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
            </div>
          }
        </okr-section-panel>
      </ng-template>
    </okr-article-editor-surface>
  `,
})
export class JournalArticleEditor {
  private readonly picker = inject(SECTION_IMAGE_PICKER, { optional: true });

  // inputs
  public readonly formData = model.required<SectionModel>();
  /** the section as stored; `formData` may have been completed or changed by others */
  public readonly opened = input.required<ArticleSection>();
  public readonly journal = input.required<JournalEditContext | undefined>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();

  // outputs
  public readonly valid = output<boolean>();

  // children
  private readonly surface = viewChild.required(ArticleEditorSurface);

  protected readonly i18n = inject(I18nService).translateAll({ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS }) as SectionI18n & ArticleEditorI18n;
  protected readonly profile = JOURNAL_PROFILE;
  protected readonly openedIds: ReadonlySet<string> = new Set([JOURNAL_PHOTOS_ID, JOURNAL_TEXT_ID]);
  /** photos come from the journal's picker */
  protected readonly noUpload = (): void => undefined;

  // the section
  protected readonly history = linkedSignal<EditorHistory<EditorState>>(() => createHistory(stateOf(this.opened())));
  protected readonly section = computed(() => this.history().present.section);
  private readonly value = computed(() => journalArticleValue(this.opened(), this.section()));
  protected readonly images = computed(() => this.section().properties.images ?? []);
  /** complete for the panel; stored as it is until the author changes it */
  protected readonly imageStyle = computed(() => resolveImageStyle(this.section().properties.imageStyle));
  protected readonly imageLayout = computed(() => this.section().properties.imageLayout);
  protected readonly audience = computed(() => imageAudienceOf(this.section().roleNeeded));

  /** read by the surface in a computed: a photo that arrives shows at once */
  protected readonly display = computed(() => {
    const missing = missingPhotoUrl(this.journal()?.missingPhoto ?? '');
    let drawn: ArticleSection | undefined;
    return (section: ArticleSection): ArticleSection =>
      (drawn = withSameBlocks(drawn, withDisplayUrls(section, (image) => this.picker?.displayUrl(image) || missing)));
  });

  // errors: one run of the suite, on the fields as they are saved (with `blocks` it would skip the photos)
  private readonly result = computed(() => articleSectionValidations(journalArticleResult(this.opened(), this.section())));
  protected readonly errors = computed(() => this.result().getErrors() as SectionErrors);
  protected readonly canvasErrors = computed(() => journalPhotoErrors(this.errors()));
  protected readonly photoRest = computed(() => restErrors(this.errors(), PHOTO_PANEL_FIELDS));
  protected readonly sectionRest = computed(() => restErrors(this.errors(), JOURNAL_SECTION_PANEL_FIELDS));

  constructor() {
    effect(() => this.valid.emit(this.result().isValid()));
    // a change from outside (the window's «Abbrechen») is a step that can be undone
    effect(() => {
      const current = this.formData() as ArticleSection;
      untracked(() => {
        if (current === this.value() || isSameValue(current, this.value())) return;
        this.surface().step((history) => restore(history, stateOf(current)));
      });
    });
  }

  /************************************** changes *********************************************** */
  /** Every change comes through here, those of the canvas and the panel, undo and redo; a selection writes nothing. */
  protected onHistoryChange(history: EditorHistory<EditorState>): void {
    const before = this.section();
    this.history.set(history);
    if (this.section() !== before) this.formData.set(this.value());
  }

  protected setImages(images: ImageConfig[]): void {
    this.change((section) => withJournalPhotoChange(section, { images }));
  }

  protected setImageStyle(imageStyle: ImageStyle): void {
    this.change((section) => withJournalPhotoChange(section, { imageStyle }));
  }

  protected setImageLayout(imageLayout: string | undefined): void {
    this.change((section) => withJournalPhotoChange(section, { imageLayout }));
  }

  /** the comments and reactions; the title is typed on the canvas */
  protected setSection(section: SectionModel): void {
    this.change(() => section as ArticleSection);
  }

  private change(go: (section: ArticleSection) => ArticleSection): void {
    this.surface().change((history) => changeSection(history, go(history.present.section)));
  }
}
