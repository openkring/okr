import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton } from '@ionic/angular';

import { ArticleHeaderEdit, historyKey, type ArticleHeaderChange } from '@okr/cms-article-feature';
import { ImagesConfiguration, JOURNAL_SECTION_PANEL_FIELDS, SECTION_PANEL_FIELDS, SectionPanel, VideoPanel } from '@okr/cms-section-ui';
import {
  ARTICLE_EDITOR_I18N_KEYS, createHistory, JOURNAL_VIDEO_CLIPS_MAX, journalModeSectionFields, record, redo, restErrors, SECTION_I18N_KEYS,
  undo, VIDEO_EDITOR_I18N_KEYS, videoSectionValidations, type ArticlePreviewDevice, type EditorHistory, type SectionErrors, type VideoEditorI18n,
} from '@okr/cms-section-util';
import { videoAspectRatioCss, videoSourceOf } from '@okr/content-document-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel, ImageConfig, isSameValue, SectionModel, UserModel, VIDEO_CONFIG_SHAPE, VideoConfig, VideoSection } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, EditorPanelWidth, PanelWidthToggle } from '@okr/shared-ui';

import type { JournalEditContext } from './journal-edit-context';
import { VideoSectionComponent } from './video-section';

type Selection = 'section' | 'video';
type Device = Exclude<ArticlePreviewDevice, 'auto'>;
const DEVICES: readonly Device[] = ['mobile', 'tablet', 'desktop'];
const DEVICE_WIDTHS: Record<Device, string> = { mobile: '390px', tablet: '768px', desktop: '100%' };
/** the error names the video panel shows at a field */
const VIDEO_FIELDS = ['url', 'baseUrl', 'documentKey', 'aspectRatio'];
/** the same in the travel journal: the fields its record carries */
const JOURNAL_VIDEO_FIELDS: readonly string[] = journalModeSectionFields('video');

/**
 * The graphical editor of a video section, as the button editor is one of a button: a toolbar (devices, undo, redo), the section as
 * readers see it, and a panel. Title, subtitle and intro are typed in place (`okr-article-header-edit`, the same as in an article).
 * A click on the video shows its settings (`okr-video-panel`: the link as copied, and the format); otherwise the panel shows the
 * section's own settings (`okr-section-config part="appearance"`, shared by every section type), tags and notes.
 *
 * The video is drawn by `okr-video-section` itself, under a cover that takes the click: while the video is selected the cover is
 * gone, so the player can be tried.
 *
 * In the travel journal (`journalMode`) a section plays clips of the journal instead of a link: only the title is typed, the clips are
 * drawn by the story page's own template (`journal.clipsPreview`), and the panel is the list of clips. The link and the format are
 * neither shown nor completed with defaults, as the journal does not store them.
 *
 * It edits `formData` of `SectionEditModal`, which saves (change confirmation) as for every other
 * section. The undo history is its own; a change from outside (the modal's «Abbrechen») is a step too.
 */
@Component({
  selector: 'okr-video-editor',
  standalone: true,
  imports: [
    PanelWidthToggle, ArticleHeaderEdit, ErrorNote, ImagesConfiguration, SectionPanel, NgTemplateOutlet, SvgIconPipe, VideoPanel, VideoSectionComponent,
    IonButton, IonCard, IonCardContent, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton,
  ],
  host: { '(document:keydown)': 'onKeydown($event)' },
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; }
    .bar { flex: none; display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 8px; border-bottom: 1px solid var(--ion-color-light-shade); }
    .bar ion-segment { flex: none; width: 300px; min-height: 36px; }
    .bar ion-segment-button { min-height: 34px; min-width: 0; --padding-start: 4px; --padding-end: 4px; }
    .bar ion-button { flex: none; margin: 0; }
    .work { flex: 1; min-height: 0; display: flex; }
    .canvas { flex: 1; min-width: 0; overflow: auto; padding: 16px; background: var(--ion-color-light); }
    .page { margin: 0 auto; transition: max-width 0.2s ease; }
    .page ion-card { margin: 0; }
    .video-cell { position: relative; border-radius: 8px; padding: 4px; outline: 1px dashed transparent; }
    .video-cell:hover { outline-color: color-mix(in srgb, var(--ion-color-primary) 40%, transparent); }
    .video-cell.selected { outline: 2px solid var(--ion-color-primary); }
    /* clips whose records are not here yet draw nothing: the cell stays large enough to be clicked */
    .video-cell.journal { min-height: 56px; }
    .cover { position: absolute; inset: 0; z-index: 1; cursor: pointer; border-radius: 8px; }
    .empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; width: 100%; max-height: 60vh; margin: 0 auto;
      color: var(--ion-color-medium); background: var(--ion-color-light-tint); border: 1px dashed var(--ion-color-medium-tint); border-radius: 6px; text-align: center; padding: 8px; }
    .empty ion-icon { font-size: 40px; }
    .hint { display: block; margin: 12px 4px 0; font-size: 0.85rem; }
    .panel { flex: none; width: 360px; overflow: auto; overscroll-behavior: contain; padding-bottom: 24px; border-inline-start: 1px solid var(--ion-color-light-shade); background: var(--ion-background-color, #fff); }
    /* the settings panel at half the width (okr-panel-width-toggle), side by side only */
    @media (width >= 1024px) { .panel.wide { width: 50%; } }
    .panel-head { display: flex; align-items: center; gap: 4px; padding: 12px 16px 0; }
    .panel-head h2 { flex: 1; margin: 0; font-size: 1.1rem; font-weight: 600; }
    .rest { padding: 0 16px; }
    @media (width < 1024px) {
      .work { flex-direction: column; }
      .canvas { flex: 1 1 0; }
      .panel { flex: 0 1 auto; width: auto; max-height: 45%; border-inline-start: 0; border-top: 1px solid var(--ion-color-light-shade); }
      .bar ion-segment { display: none; }
    }
  `],
  template: `
    @let t = i18n;
    <div class="bar">
      <ion-segment [value]="device()" [attr.aria-label]="t.article_editor_device_label()" (ionChange)="chooseDevice($event.detail.value)">
        @for (name of devices; track name) { <ion-segment-button [value]="name"><ion-label>{{ deviceLabels()[name] }}</ion-label></ion-segment-button> }
      </ion-segment>
      <ion-button fill="clear" size="small" [disabled]="history().past.length === 0" [title]="t.article_editor_undo()" [attr.aria-label]="t.article_editor_undo()" (click)="step('undo')">
        <ion-icon slot="icon-only" src="{{ 'undo' | svgIcon }}" aria-hidden="true" />
      </ion-button>
      <ion-button fill="clear" size="small" [disabled]="history().future.length === 0" [title]="t.article_editor_redo()" [attr.aria-label]="t.article_editor_redo()" (click)="step('redo')">
        <ion-icon slot="icon-only" src="{{ 'redo' | svgIcon }}" aria-hidden="true" />
      </ion-button>
      <okr-panel-width-toggle [widenLabel]="t.article_editor_panel_widen()" [narrowLabel]="t.article_editor_panel_narrow()" />
    </div>
    <div class="work">
      <div class="canvas">
        <div class="page" [style.max-width]="deviceWidth()">
          <ion-card>
            <okr-article-header-edit [title]="section().title ?? ''" [subTitle]="section().subTitle ?? ''" [intro]="section().intro ?? ''" [introPosition]="section().introPosition ?? 'below'"
              [titlePlaceholder]="t.article_editor_canvas_titlePlaceholder()" [subTitlePlaceholder]="t.article_editor_canvas_subTitlePlaceholder()"
              [introPlaceholder]="t.article_editor_canvas_introPlaceholder()" [titleOnly]="journalMode()" (headerChange)="onHeaderChange($event)" />
            <ion-card-content>
              <div class="video-cell" [class.journal]="journalMode()" [class.selected]="selected() === 'video'">
                @if (selected() !== 'video') {
                  <div class="cover" role="button" tabindex="0" [attr.aria-label]="t.video_editor_canvas_select()" (click)="select('video')" (keydown.enter)="select('video')"></div>
                }
                @if (hasVideo()) {
                  @if (journalMode()) {
                    <ng-container [ngTemplateOutlet]="journal()?.clipsPreview ?? null" [ngTemplateOutletContext]="{ $implicit: section() }" />
                  } @else {
                    <okr-video-section [section]="preview()" />
                  }
                } @else {
                  <div class="empty" [style.aspect-ratio]="aspectRatio()">
                    <ion-icon src="{{ 'video' | svgIcon }}" aria-hidden="true" />
                    <span>{{ journalMode() ? t.video_editor_journal_empty() : t.video_editor_canvas_empty() }}</span>
                  </div>
                }
              </div>
            </ion-card-content>
          </ion-card>
          @if (!journalMode()) { <ion-note class="hint">{{ t.video_editor_canvas_hint() }}</ion-note> }
        </div>
      </div>

      <div class="panel" [class.wide]="panelWidth.wide()" role="region" [attr.aria-label]="t.video_editor_panel_label()">
        @if (selected() === 'video') {
          <div class="panel-head">
            <ion-button fill="clear" size="small" [title]="t.video_editor_panel_back()" [attr.aria-label]="t.video_editor_panel_back()" (click)="select('section')">
              <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />
            </ion-button>
            <h2>{{ t.video_editor_panel_video() }}</h2>
          </div>
          <ng-container [ngTemplateOutlet]="restErrors" />
          @if (journalMode()) {
            <okr-images-config [images]="clips()" (imagesChange)="setClips($event)" kind="video" [max]="clipsMax" [title]="t.journal_clips()" [emptyText]="t.journal_empty()"
              [requirePicker]="true" storagePath="" [currentUser]="currentUser()" [readOnly]="false" [i18n]="t" />
            <div class="rest"><okr-error-note [errors]="errors()['clips'] ?? []" /></div>
          } @else {
            <okr-video-panel [config]="config()" (configChange)="setConfig($event)" [linkOrigins]="appStore.appLinkOrigins()"
              [errors]="errors()" [readOnly]="false" [i18n]="t" />
          }
        } @else {
          <okr-section-panel [title]="t.video_editor_panel_section()" [section]="section()" (sectionChange)="setSection($event)" [(showDetails)]="sectionDetails"
            [currentUser]="currentUser()" [roles]="roles()" [states]="states()" [allTags]="allTags()" [i18n]="t" [errors]="errors()" [journalMode]="journalMode()">
            <ng-container ngProjectAs="[okrPanelErrors]"><ng-container [ngTemplateOutlet]="restErrors" /></ng-container>
          </okr-section-panel>
        }
        <ng-template #restErrors>
          <!-- errors that no field of this panel shows, so that a missing save banner is never unexplained -->
          @if (rest().length > 0) {
            <div class="rest">
              <ion-note>{{ t.video_editor_panel_errors() }}</ion-note>
              @for (error of rest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
            </div>
          }
        </ng-template>
      </div>
    </div>
  `,
})
export class VideoEditor {
  protected readonly panelWidth = inject(EditorPanelWidth);
  private readonly i18nService = inject(I18nService);
  protected readonly appStore = inject(AppStore);

  // inputs
  public readonly formData = model.required<VideoSection>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();
  public readonly allTags = input('');
  /** travel journal (spec 1.233 §9.2): the story page's clips on the canvas, the list of clips in the panel */
  public readonly journalMode = input(false);
  /** travel journal: draws the clips (`clipsPreview`) */
  public readonly journal = input<JournalEditContext | undefined>();

  // outputs
  public readonly valid = output<boolean>();

  protected readonly i18n = this.i18nService.translateAll({ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS, ...VIDEO_EDITOR_I18N_KEYS }) as VideoEditorI18n;
  protected readonly devices = DEVICES;

  // the section
  protected readonly section = computed(() => this.formData());
  protected readonly config = computed<VideoConfig>(() => ({ ...VIDEO_CONFIG_SHAPE, ...(this.section().properties ?? {}) }));
  /** journal: the clips the section plays, as stored (references without a url) */
  protected readonly clips = computed<ImageConfig[]>(() => this.section().properties?.clips ?? []);
  protected readonly clipsMax = JOURNAL_VIDEO_CLIPS_MAX;
  protected readonly hasVideo = computed(() => (this.journalMode() ? this.clips().length > 0 : videoSourceOf(this.config()) !== undefined));
  protected readonly aspectRatio = computed(() => videoAspectRatioCss(this.config().aspectRatio));
  /** the video as readers see it, without the header: that one is typed above */
  protected readonly preview = computed<VideoSection>(() => ({ ...this.section(), title: '', subTitle: '', intro: '', properties: this.config() }));

  // selection, devices
  protected readonly selected = signal<Selection>('section');
  protected readonly device = signal<Device>('desktop');
  protected readonly deviceWidth = computed(() => DEVICE_WIDTHS[this.device()]);
  protected readonly deviceLabels = computed<Record<Device, string>>(() => ({
    mobile: this.i18n.article_editor_device_mobile(), tablet: this.i18n.article_editor_device_tablet(), desktop: this.i18n.article_editor_device_desktop(),
  }));

  // errors: one run of the suite for canvas and panels
  private readonly result = computed(() => videoSectionValidations(this.section()));
  protected readonly errors = computed(() => this.result().getErrors() as SectionErrors);
  protected readonly rest = computed(() => {
    const onVideo = this.selected() === 'video';
    const shown = this.journalMode() ? (onVideo ? JOURNAL_VIDEO_FIELDS : JOURNAL_SECTION_PANEL_FIELDS) : onVideo ? VIDEO_FIELDS : SECTION_PANEL_FIELDS;
    return restErrors(this.errors(), shown);
  });

  /** the toggle in the head of «Abschnitt»: off when the editor opens */
  protected readonly sectionDetails = signal(false);

  // undo history
  /** starts with the first value of `formData` (a model has none while the component is created) */
  protected readonly history = signal<EditorHistory<VideoSection | undefined>>(createHistory<VideoSection | undefined>(undefined));

  constructor() {
    effect(() => this.valid.emit(this.result().isValid()));
    // a change from outside (the modal's «Abbrechen») is a step that can be undone
    effect(() => {
      const current = this.formData();
      untracked(() => {
        const history = this.history();
        if (history.present === undefined) {
          this.history.set(createHistory<VideoSection | undefined>(current));
          if (!this.hasVideo()) this.selected.set('video');   // a new section has no video yet: its link (journal: its clips) comes first
        } else if (current !== history.present) this.history.set(record(history, current));
      });
    });
  }

  /************************************** changes *********************************************** */
  /** `tag`: typing into the same field within a pause makes one step */
  private change(next: VideoSection, tag?: string): void {
    this.history.update((h) => record(h, next, { tag }));
    this.formData.set(next);
  }

  protected setSection(section: SectionModel): void {
    if (section !== this.section()) this.change(section as VideoSection, 'section');
  }

  protected onHeaderChange({ field, value }: ArticleHeaderChange): void {
    this.change({ ...this.section(), [field]: value }, field);
  }

  protected setConfig(config: VideoConfig): void {
    this.change({ ...this.section(), properties: config }, 'video');
  }

  /** journal: only the clips change; nothing else of the settings is written. Each change of the list is a step of its own. */
  protected setClips(clips: ImageConfig[]): void {
    if (!isSameValue(clips, this.clips())) this.change({ ...this.section(), properties: { ...this.section().properties, clips } });
  }

  protected step(direction: 'undo' | 'redo'): void {
    const next = direction === 'undo' ? undo(this.history()) : redo(this.history());
    if (next === this.history() || next.present === undefined) return;
    this.history.set(next);
    this.formData.set(next.present);
  }

  /** Cmd/Ctrl+Z and the like, except in a field of the panel, which keeps its own. */
  protected onKeydown(event: KeyboardEvent): void {
    const key = historyKey(event);
    if (!key || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, ion-input, ion-textarea, ion-select')) return;
    event.preventDefault();
    this.step(key);
  }

  protected select(selection: Selection): void {
    this.selected.set(selection);
  }

  protected chooseDevice(value: unknown): void {
    const device = DEVICES.find((d) => d === value);
    if (device) this.device.set(device);
  }

}
