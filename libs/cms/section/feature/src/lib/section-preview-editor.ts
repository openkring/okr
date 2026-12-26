import { Component, computed, effect, inject, input, model, output, signal, untracked, viewChild } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import {
  IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonItem, IonLabel, IonNote, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonToggle,
} from '@ionic/angular';
import { catchError, map, of, switchMap } from 'rxjs';

import { ArticleHeaderEdit, historyKey, type ArticleHeaderChange } from '@okr/cms-article-feature';
import { AlbumConfiguration, EventsConfiguration, NewsConfiguration, SECTION_PANEL_FIELDS, SectionPanel } from '@okr/cms-section-ui';
import { FolderService } from '@okr/content-folder-data-access';
import { DEFAULT_ACCEPT_ATTRIBUTE } from '@okr/shared-constants';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import {
  ARTICLE_EDITOR_I18N_KEYS, createHistory, PREVIEW_EDITOR_I18N_KEYS, record, redo, restErrors, SECTION_I18N_KEYS, undo, validateSection,
  type ArticlePreviewDevice, type EditorHistory, type PreviewEditorI18n, type SectionErrors,
} from '@okr/cms-section-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import {
  AlbumConfig, AlbumSection, CalendarCollection, CalendarModel, CategoryListModel, EventsConfig, EventsSection, NewsConfig, NewsSection, OrgchartConfig,
  OrgchartSection, SectionModel, UserModel,
} from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, EditorPanelWidth, PanelWidthToggle } from '@okr/shared-ui';
import { getSystemQuery } from '@okr/shared-util-core';

import { AlbumSectionComponent } from './album-section';
import { SectionDispatcher } from './section-dispatcher';

type Device = Exclude<ArticlePreviewDevice, 'auto'>;
const DEVICES: readonly Device[] = ['mobile', 'tablet', 'desktop'];
const DEVICE_WIDTHS: Record<Device, string> = { mobile: '390px', tablet: '768px', desktop: '100%' };
/** the error names the type's card shows at a field, besides those of «Abschnitt» */
const TYPE_FIELDS = ['moreUrl', 'maxEvents', 'maxItems', 'folder', 'albumStyle', 'showVideos', 'showStreamingVideos', 'showDocs', 'showPdfs'];

/**
 * The preview editor (spec 1.202 §2): one graphical editor for every section that shows live data (news, events, …). A toolbar
 * (devices, undo, redo), the section as readers see it, and a panel. Title, subtitle and intro are typed in place, as in the article
 * and video editors. Nothing on the canvas is selected: the section is drawn under a cover (its links and buttons would leave the
 * editor), and the panel shows «Abschnitt» (`okr-section-panel`) with the type's own card below. The toggle in the panel's head
 * («Erweitert») shows type and key, tags and notes, and the type's rarely used settings (the config component's `advanced`).
 *
 * It edits `formData` of `SectionEditModal`, which saves (change confirmation) as for every other section. The undo history is its
 * own; a change from outside (the modal's «Abbrechen») is a step too. A type joins with a case in the panel and in PREVIEW_EDITOR_TYPES.
 */
@Component({
  selector: 'okr-section-preview-editor',
  standalone: true,
  imports: [
    PanelWidthToggle, AlbumConfiguration, AlbumSectionComponent, ArticleHeaderEdit, ErrorNote, EventsConfiguration, NewsConfiguration, SectionDispatcher, SectionPanel, SvgIconPipe,
    IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonItem, IonLabel, IonNote, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonToggle,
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
    .page > ion-card { margin: 0; }
    .preview { position: relative; }
    .cover { position: absolute; inset: 0; z-index: 1; }
    .hint { display: block; margin: 12px 4px 0; font-size: 0.85rem; }
    .panel { flex: none; width: 360px; overflow: auto; overscroll-behavior: contain; padding-bottom: 24px; border-inline-start: 1px solid var(--ion-color-light-shade); background: var(--ion-background-color, #fff); }
    /* the settings panel at half the width (okr-panel-width-toggle), side by side only */
    @media (width >= 1024px) { .panel.wide { width: 50%; } }
    .rest { padding: 0 16px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 4px; }
    .actions ion-button { margin: 0; }
    .file-input { display: none; }
    .helper { display: block; font-size: 0.85rem; }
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
      <div class="canvas" role="region" [attr.aria-label]="t.preview_editor_canvas_label()">
        <div class="page" [style.max-width]="deviceWidth()">
          <ion-card>
            <okr-article-header-edit [title]="section().title ?? ''" [subTitle]="section().subTitle ?? ''" [intro]="section().intro ?? ''" [introPosition]="section().introPosition ?? 'below'"
              [titlePlaceholder]="t.article_editor_canvas_titlePlaceholder()" [subTitlePlaceholder]="t.article_editor_canvas_subTitlePlaceholder()"
              [introPlaceholder]="t.article_editor_canvas_introPlaceholder()" (headerChange)="onHeaderChange($event)" />
          </ion-card>
          <!-- the section as readers see it, without its header (typed above); the cover keeps its links and buttons from leaving the editor -->
          @if (section().type === 'album') {
            <!-- the album stays live: folders open in place, and uploads go into the folder it shows -->
            <okr-album-section [section]="albumPreview()" [editMode]="true" [browseInEditMode]="true" [showStyleSelect]="false" />
          } @else {
            <div class="preview">
              <div class="cover" aria-hidden="true"></div>
              <okr-section-dispatcher [section]="preview()" [currentUser]="currentUser()" [editMode]="true" />
            </div>
          }
          <ion-note class="hint">{{ t.preview_editor_canvas_hint() }}</ion-note>
        </div>
      </div>

      <div class="panel" [class.wide]="panelWidth.wide()" role="region" [attr.aria-label]="t.preview_editor_panel_label()">
        <okr-section-panel [section]="section()" (sectionChange)="setSection($event)" [(showDetails)]="advanced"
          [currentUser]="currentUser()" [roles]="roles()" [states]="states()" [allTags]="allTags()" [i18n]="t" [errors]="errors()">
          <ng-container ngProjectAs="[okrPanelErrors]">
            <!-- errors that no field of this panel shows, so that a missing save banner is never unexplained -->
            @if (rest().length > 0) {
              <div class="rest">
                <ion-note>{{ t.preview_editor_panel_errors() }}</ion-note>
                @for (error of rest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
              </div>
            }
          </ng-container>
          @switch (section().type) {
            @case ('news') {
              <okr-news-config [formData]="newsConfig()" (formDataChange)="setProperties($event, 'news')" [advanced]="advanced()" [narrow]="true"
                [readOnly]="false" [i18n]="t" [errors]="errors()" />
            }
            @case ('events') {
              <!-- the calendar is the section's name: chosen here, not typed (spec 1.202 §4) -->
              <ion-card>
                <ion-card-header><ion-card-title>{{ t.preview_editor_calendar_label() }}</ion-card-title></ion-card-header>
                <ion-card-content>
                  <ion-select [label]="t.preview_editor_calendar_label()" labelPlacement="stacked" interface="popover"
                    [value]="section().name" (ionChange)="setCalendar($event.detail.value)">
                    <ion-select-option value="all">{{ t.preview_editor_calendar_all() }}</ion-select-option>
                    <ion-select-option value="my">{{ t.preview_editor_calendar_my() }}</ion-select-option>
                    @for (calendar of calendarChoices(); track calendar.okey) {
                      <ion-select-option [value]="calendar.okey">{{ calendar.name }}</ion-select-option>
                    }
                  </ion-select>
                  <ion-note>{{ t.preview_editor_calendar_helper() }}</ion-note>
                </ion-card-content>
              </ion-card>
              <okr-events-config [formData]="eventsConfig()" (formDataChange)="setProperties($event, 'events')" [advanced]="advanced()" [narrow]="true"
                [readOnly]="false" [i18n]="t" [errors]="errors()" />
            }
            @case ('album') {
              <ion-card>
                <ion-card-header><ion-card-title>{{ t.preview_editor_album_label() }}</ion-card-title></ion-card-header>
                <ion-card-content>
                  <ion-select [label]="t.preview_editor_album_folder_label()" labelPlacement="stacked" interface="popover"
                    [value]="albumFolder()" (ionChange)="setAlbumFolder($event.detail.value)">
                    @for (folder of folderChoices(); track folder.okey) {
                      <ion-select-option [value]="folder.okey">{{ folder.name }}</ion-select-option>
                    }
                  </ion-select>
                  <ion-note class="helper">{{ t.preview_editor_album_folder_helper() }}</ion-note>
                  <okr-error-note [errors]="errorsFor('folder')" />
                  @if (album()?.canUpload()) {
                    <div class="actions">
                      <input #fileInput class="file-input" type="file" multiple [accept]="accept" (change)="uploadFiles($event)" />
                      <ion-button size="small" (click)="pickAlbumFiles(fileInput)">
                        <ion-icon slot="start" src="{{ 'upload' | svgIcon }}" aria-hidden="true" />{{ t.preview_editor_album_upload() }}
                      </ion-button>
                      <ion-button size="small" fill="outline" (click)="album()?.addFolder()">
                        <ion-icon slot="start" src="{{ 'folder' | svgIcon }}" aria-hidden="true" />{{ t.preview_editor_album_new_folder() }}
                      </ion-button>
                    </div>
                    <ion-note class="helper">{{ t.preview_editor_album_upload_helper() }}</ion-note>
                  } @else {
                    <ion-note class="helper">{{ t.preview_editor_album_no_upload() }}</ion-note>
                  }
                </ion-card-content>
              </ion-card>
              <okr-album-config [formData]="albumConfig()" (formDataChange)="setProperties($event, 'album')" [albumStyles]="albumStyles()"
                [showFolder]="false" [advanced]="advanced()" [narrow]="true" [readOnly]="false" [i18n]="t" [errors]="errors()" />
            }
            @case ('orgchart') {
              <ion-card>
                <ion-card-header><ion-card-title>{{ t.preview_editor_orgchart_label() }}</ion-card-title></ion-card-header>
                <ion-card-content>
                  <ion-select [label]="t.preview_editor_orgchart_top_label()" labelPlacement="stacked" interface="popover"
                    [value]="orgchartConfig().topElement" (ionChange)="setOrgchart({ topElement: $event.detail.value }, 'topElement')">
                    @for (top of topChoices(); track top.key) {
                      <ion-select-option [value]="top.key">{{ top.name }}</ion-select-option>
                    }
                  </ion-select>
                  <ion-note class="helper">{{ t.preview_editor_orgchart_top_helper() }}</ion-note>
                  <ion-select [label]="t.preview_editor_orgchart_display_label()" labelPlacement="stacked" interface="popover"
                    [value]="orgchartConfig().display ?? 'vertical'" (ionChange)="setOrgchart({ display: $event.detail.value }, 'display')">
                    <ion-select-option value="vertical">{{ t.preview_editor_orgchart_display_vertical() }}</ion-select-option>
                    <ion-select-option value="horizontal">{{ t.preview_editor_orgchart_display_horizontal() }}</ion-select-option>
                  </ion-select>
                  <ion-item lines="none">
                    <ion-toggle [checked]="orgchartConfig().showName ?? true" (ionChange)="setOrgchart({ showName: $event.detail.checked }, 'showName')">
                      {{ t.preview_editor_orgchart_show_name() }}
                    </ion-toggle>
                  </ion-item>
                  @if (advanced()) {
                    <ion-item lines="none">
                      <ion-toggle [checked]="orgchartConfig().showAvatar ?? true" (ionChange)="setOrgchart({ showAvatar: $event.detail.checked }, 'showAvatar')">
                        {{ t.preview_editor_orgchart_show_avatar() }}
                      </ion-toggle>
                    </ion-item>
                  }
                </ion-card-content>
              </ion-card>
            }
          }
        </okr-section-panel>
      </div>
    </div>
  `,
})
export class SectionPreviewEditor {
  protected readonly panelWidth = inject(EditorPanelWidth);
  private readonly i18nService = inject(I18nService);
  private readonly appStore = inject(AppStore);
  private readonly folderService = inject(FolderService);

  // inputs
  public readonly formData = model.required<SectionModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();
  public readonly allTags = input('');
  /** the 'album_style' category, for an album */
  public readonly albumStyles = input<CategoryListModel>({ items: [] } as unknown as CategoryListModel);

  // outputs
  public readonly valid = output<boolean>();

  protected readonly i18n = this.i18nService.translateAll({ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS, ...PREVIEW_EDITOR_I18N_KEYS }) as PreviewEditorI18n;
  protected readonly devices = DEVICES;

  // the section
  protected readonly section = computed(() => this.formData());
  /** the section as readers see it, without the header: that one is typed above */
  protected readonly preview = computed<SectionModel>(() => ({ ...this.section(), title: '', subTitle: '', intro: '' }));
  protected readonly newsConfig = computed(() => ((this.section() as NewsSection).properties ?? {}) as NewsConfig);
  protected readonly albumConfig = computed(() => ((this.section() as AlbumSection).properties ?? {}) as AlbumConfig);
  protected readonly orgchartConfig = computed(() => ((this.section() as OrgchartSection).properties ?? {}) as OrgchartConfig);
  /** the album without its header, as `preview` */
  protected readonly albumPreview = computed(() => this.preview() as AlbumSection);
  protected readonly album = viewChild(AlbumSectionComponent);
  protected readonly accept = DEFAULT_ACCEPT_ATTRIBUTE;
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });

  /** the album's folder: the chosen one, else the folder named like the section (AlbumStore.setConfig) */
  protected readonly albumFolder = computed(() => this.albumConfig().folder || this.section().name || '');
  private readonly isAlbum = computed(() => this.section().type === 'album');
  private readonly folders = toSignal(toObservable(this.isAlbum).pipe(
    switchMap((ok) => (ok ? this.folderService.list().pipe(catchError(() => of([]))) : of([]))),
    map((list) => list.map((folder) => ({ okey: folder.okey, name: folder.title || folder.name || folder.okey }))
      .sort((a, b) => a.name.localeCompare(b.name))),
  ), { initialValue: [] as { okey: string; name: string }[] });
  /** the stored folder stays a choice even when it is not (or no longer) in the list */
  protected readonly folderChoices = computed(() => {
    const key = this.albumFolder();
    const list = this.folders();
    return !key || list.some((f) => f.okey === key) ? list : [...list, { okey: key, name: key }];
  });

  /** the top of an organisation chart: an org or a group, as "modelType.okey" */
  protected readonly topChoices = computed(() => {
    if (this.section().type !== 'orgchart') return [];
    const list = [
      ...this.appStore.allOrgs().map((org) => ({ key: `org.${org.okey}`, name: org.name || org.okey })),
      ...this.appStore.allGroups().map((group) => ({ key: `group.${group.okey}`, name: group.name || group.okey })),
    ];
    const top = this.orgchartConfig().topElement;
    return !top || list.some((c) => c.key === top) ? list : [...list, { key: top, name: top }];
  });

  protected readonly eventsConfig = computed(() => ((this.section() as EventsSection).properties ?? {}) as EventsConfig);

  /** the calendars an events section may show, by name; loaded for an events section only */
  private readonly isEvents = computed(() => this.section().type === 'events');
  private readonly calendars = toSignal(toObservable(this.isEvents).pipe(
    switchMap((ok) => (ok
      ? this.appStore.firestoreService.searchData<CalendarModel>(CalendarCollection, getSystemQuery(this.appStore.tenantId()), 'name', 'asc').pipe(catchError(() => of([])))
      : of([] as CalendarModel[]))),
    map((list) => list.map((calendar) => ({ okey: calendar.okey, name: calendar.name || calendar.okey }))),
  ), { initialValue: [] as { okey: string; name: string }[] });
  /** the stored calendar stays a choice even when it is not (or no longer) in the list */
  protected readonly calendarChoices = computed(() => {
    const name = this.section().name ?? '';
    const list = this.calendars();
    return !name || name === 'all' || name === 'my' || list.some((c) => c.okey === name) ? list : [...list, { okey: name, name }];
  });

  // devices
  protected readonly device = signal<Device>('desktop');
  protected readonly deviceWidth = computed(() => DEVICE_WIDTHS[this.device()]);
  protected readonly deviceLabels = computed<Record<Device, string>>(() => ({
    mobile: this.i18n.article_editor_device_mobile(), tablet: this.i18n.article_editor_device_tablet(), desktop: this.i18n.article_editor_device_desktop(),
  }));

  /** «Erweitert», the toggle in the head of «Abschnitt»: off when the editor opens */
  protected readonly advanced = signal(false);

  // errors: one run of the section's suite for panel and save
  private readonly result = computed(() => validateSection(this.section()));
  protected readonly errors = computed(() => this.result().getErrors() as SectionErrors);
  protected readonly rest = computed(() => restErrors(this.errors(), [...SECTION_PANEL_FIELDS, ...TYPE_FIELDS]));

  // undo history
  /** starts with the first value of `formData` (a model has none while the component is created) */
  protected readonly history = signal<EditorHistory<SectionModel | undefined>>(createHistory<SectionModel | undefined>(undefined));

  constructor() {
    effect(() => this.valid.emit(this.result().isValid()));
    // a change from outside (the modal's «Abbrechen») is a step that can be undone
    effect(() => {
      const current = this.formData();
      untracked(() => {
        const history = this.history();
        if (history.present === undefined) this.history.set(createHistory<SectionModel | undefined>(current));
        else if (current !== history.present) this.history.set(record(history, current));
      });
    });
  }

  /************************************** changes *********************************************** */
  /** `tag`: typing into the same field within a pause makes one step */
  private change(next: SectionModel, tag?: string): void {
    this.history.update((h) => record(h, next, { tag }));
    this.formData.set(next);
  }

  protected setSection(section: SectionModel): void {
    if (section !== this.section()) this.change(section, 'section');
  }

  protected onHeaderChange({ field, value }: ArticleHeaderChange): void {
    this.change({ ...this.section(), [field]: value } as SectionModel, field);
  }

  protected setProperties(properties: NewsConfig | EventsConfig | AlbumConfig, tag: string): void {
    this.change({ ...this.section(), properties } as SectionModel, tag);
  }

  protected setAlbumFolder(value: unknown): void {
    if (typeof value === 'string' && value !== this.albumFolder()) this.setProperties({ ...this.albumConfig(), folder: value }, 'folder');
  }

  protected setOrgchart(patch: Partial<OrgchartConfig>, tag: string): void {
    this.change({ ...this.section(), properties: { ...this.orgchartConfig(), ...patch } } as SectionModel, tag);
  }

  /**
   * With the app's file-source picker: upload into, or link a stored document into, the folder the album
   * on the canvas shows (no re-upload). Without it the file dialog opens directly. No `await` before
   * pick() / click(): Safari opens a file dialog only inside the tap.
   */
  protected pickAlbumFiles(fileInput: HTMLInputElement): void {
    const album = this.album();
    if (!this.filePicker || !album) {
      fileInput.click();
      return;
    }
    void this.filePicker.pick({ preset: 'document', multiple: true }).then(async (result) => {
      if (result.kind === 'files') await album.addFiles(result.files);
      else if (result.kind === 'documents') await album.linkDocuments(result.documents);
    }).catch((ex: unknown) => album.addFailed(ex));
  }

  /** uploads into the folder the album on the canvas shows (AlbumStore.addFiles) */
  protected async uploadFiles(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length > 0) await this.album()?.addFiles(files);
  }

  protected errorsFor(field: string): string[] {
    return this.errors()[field] ?? [];
  }

  protected setCalendar(value: unknown): void {
    if (typeof value === 'string' && value !== this.section().name) this.change({ ...this.section(), name: value }, 'calendar');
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

  protected chooseDevice(value: unknown): void {
    const device = DEVICES.find((d) => d === value);
    if (device) this.device.set(device);
  }
}
