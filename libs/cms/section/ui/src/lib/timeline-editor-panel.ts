import { Component, computed, input, model, output, signal } from '@angular/core';
import {
  IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton,
} from '@ionic/angular';

import {
  CalEventModel, CategoryListModel, ColorIonic, IMAGE_CONFIG_SHAPE, ImageConfig, isSameValue, SectionModel, TIMELINE_COLORS, TimelineConfig,
  TimelineDateFormat, TimelineEntryBlock, TimelineEventOverride, TimelineLabelLayout, TimelineSection, TimelineSpacing, TimelineTextSize,
  TimelineTextStyle, UserModel,
} from '@okr/shared-models';
import { Checkbox, CheckboxI18n, DateInput, DateInputI18n, ErrorNote, StringSelect, StringSelectI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';
import { SvgIconPipe } from '@okr/shared-pipes';
import {
  ArticleEditorI18n, getFieldErrors, ImageUploadTarget, pickErrors, restErrors, SectionErrors, TIMELINE_LINK_LENGTH, TIMELINE_SUBTITLE_LENGTH,
  TIMELINE_TEXT_LENGTH, TIMELINE_TITLE_LENGTH, timelineColorName,
} from '@okr/cms-section-util';

import { ARTICLE_PANEL_STYLES } from './article-panel.styles';
import { ImagesConfiguration } from './images-configuration';
import { SectionPanel, SECTION_PANEL_FIELDS } from './section-panel';

/** The four named looks (spec 1.211 §7.4): A / B for a calendar, C / D for own entries. */
export type TimelineLook = 'a' | 'b' | 'c' | 'd';

const LOOKS: Record<TimelineConfig['source'], TimelineLook[]> = { calendar: ['a', 'b'], entries: ['c', 'd'] };
const SOURCES: TimelineConfig['source'][] = ['calendar', 'entries'];
const ORIENTATIONS: TimelineConfig['orientation'][] = ['horizontal', 'vertical'];
const SPACINGS: TimelineSpacing[] = ['proportional', 'even'];
const LABEL_LAYOUTS: TimelineLabelLayout[] = ['row', 'stagger', 'angled'];
const DATE_FORMATS: TimelineDateFormat[] = ['dayMonth', 'dayMonthYear', 'monthYear', 'year'];
const SIZES: TimelineTextSize[] = ['s', 'm', 'l'];

/** The entry fields that are typed into. */
type EntryText = 'title' | 'subtitle' | 'text' | 'imageAlt' | 'link';

/** The look a config draws, if it is one of the named ones of its source. */
function lookOf(config: TimelineConfig): TimelineLook | undefined {
  if (config.source === 'entries') return config.orientation === 'vertical' ? 'd' : 'c';
  if (config.orientation !== 'horizontal') return undefined;
  return config.labelLayout === 'stagger' ? 'a' : config.labelLayout === 'angled' ? 'b' : undefined;
}

/**
 * The side panel of the Zeitstrahl block editor (spec 1.211 §7.4). With a hand-written entry selected: its date, texts, picture and link;
 * with a calendar event: its title and date (read only), hide / show and its link. Without: «Abschnitt» (`okr-section-panel`) and in it
 * «Quelle», «Aussehen», «Schrift» and «Achse». Title, subtitle and intro are typed in the canvas; their errors stand at the top.
 * Every change sets `section` once; nothing is set on init. Choosing the calendar is left to the editor (`pickCalendar`).
 */
@Component({
  selector: 'okr-timeline-editor-panel',
  standalone: true,
  imports: [
    Checkbox, DateInput, ErrorNote, ImagesConfiguration, SectionPanel, StringSelect, TextareaInput, TextInput, SvgIconPipe,
    IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton,
  ],
  host: { role: 'region', '[attr.aria-label]': 'regionLabel()' },
  styles: [ARTICLE_PANEL_STYLES, `
    .row { padding: 4px 8px 8px; }
    .looks { display: flex; gap: 8px; padding: 4px 8px 8px; }
    .look { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 4px; border: 1px solid var(--ion-color-light-shade); border-radius: 6px; background: transparent; color: inherit; font: inherit; font-size: 0.8rem; cursor: pointer; }
    .look[aria-pressed="true"] { border: 2px solid var(--ion-color-primary); padding: 7px 3px; }
    .look svg { width: 96px; height: 56px; }
    .swatches { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 8px 8px; }
    .swatch { width: 28px; height: 28px; border-radius: 50%; border: 2px solid var(--ion-color-light-shade); cursor: pointer; }
    .swatch[aria-pressed="true"] { border: 3px solid var(--ion-text-color, #000); }
    .read-only { display: block; padding: 4px 16px; }
    .read-only strong { display: block; font-size: 0.8rem; font-weight: normal; opacity: 0.75; }
    .style-head { display: block; padding: 8px 16px 0; font-weight: 600; }
  `],
  template: `
    @let t = i18n();
    @if (entry(); as e) {
      <div class="panel-head">
        <ion-button fill="clear" size="small" [title]="t.timeline_editor_back()" [attr.aria-label]="t.timeline_editor_back()" (click)="deselect.emit()">
          <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />
        </ion-button>
        <h2>{{ t.timeline_editor_entry_heading() }}</h2>
      </div>
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <okr-date-input [i18n]="dateI18n()" [storeDate]="e.date" (storeDateChange)="setEntry(e.id, { date: $event })" [readOnly]="false" />
          <okr-error-note [errors]="entryErrors('date')" />
          <okr-text-input [i18n]="entryTitleI18n()" [value]="e.title" (valueChange)="setEntryText(e.id, 'title', $event)" [maxLength]="titleLength" [readOnly]="false" />
          <okr-error-note [errors]="entryErrors('title')" />
          <okr-text-input [i18n]="entrySubtitleI18n()" [value]="e.subtitle" (valueChange)="setEntryText(e.id, 'subtitle', $event)" [maxLength]="subtitleLength" [readOnly]="false" />
          <okr-error-note [errors]="entryErrors('subtitle')" />
          <okr-textarea-input [i18n]="entryTextI18n()" [value]="e.text" (valueChange)="setEntryText(e.id, 'text', $event)" [maxLength]="textLength" [errors]="entryErrors('text')" [readOnly]="false" />
        </ion-card-content>
      </ion-card>
      <ion-card>
        <ion-card-header><ion-card-title>{{ t.timeline_editor_entry_image_label() }}</ion-card-title></ion-card-header>
        <ion-card-content class="ion-no-padding">
          <okr-images-config variant="single" [images]="entryImages()" (imagesChange)="setImage(e.id, $event)" [multiple]="false" [embedded]="true" [uniqueNames]="true"
            [showType]="false" [prefillAltText]="false" [uploads]="uploads()" [uploadTarget]="uploadTarget()" [emptyText]="t.timeline_editor_entry_image_empty()"
            [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="false" [i18n]="t" />
          @if (!uploads()) { <ion-note class="note">{{ t.article_editor_image_noUpload() }}</ion-note> }
          <okr-text-input [i18n]="imageAltI18n()" [value]="e.imageAlt" (valueChange)="setEntryText(e.id, 'imageAlt', $event)" [maxLength]="titleLength" [showHelper]="true" [readOnly]="false" />
          <okr-error-note [errors]="entryErrors('imageAlt')" />
          <okr-text-input [i18n]="linkI18n()" [value]="e.link" (valueChange)="setEntryText(e.id, 'link', $event)" [maxLength]="linkLength" [showHelper]="true" [readOnly]="false" />
          <okr-error-note [errors]="entryErrors('link')" />
          <div class="actions">
            <ion-button size="small" fill="outline" color="danger" (click)="removeEntry(e.id)">
              <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" aria-hidden="true" />{{ t.timeline_editor_delete() }}
            </ion-button>
          </div>
        </ion-card-content>
      </ion-card>
    } @else if (event(); as ev) {
      <div class="panel-head">
        <ion-button fill="clear" size="small" [title]="t.timeline_editor_back()" [attr.aria-label]="t.timeline_editor_back()" (click)="deselect.emit()">
          <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />
        </ion-button>
        <h2>{{ t.timeline_editor_event_heading() }}</h2>
      </div>
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <div class="read-only"><strong>{{ t.timeline_editor_entry_title_label() }}</strong>{{ ev.name || '–' }}</div>
          <div class="read-only"><strong>{{ t.timeline_editor_entry_date_label() }}</strong>{{ eventDate() }}</div>
          <ion-note class="note">{{ t.timeline_editor_event_hint() }}</ion-note>
          @if (eventOverride().hidden) { <ion-note class="note outdated">{{ t.timeline_editor_event_hidden() }}</ion-note> }
          <div class="actions">
            @if (eventOverride().hidden) {
              <ion-button size="small" fill="outline" (click)="setOverride(ev.okey, { hidden: false })">
                <ion-icon slot="start" src="{{ 'eye-on' | svgIcon }}" aria-hidden="true" />{{ t.timeline_editor_show() }}
              </ion-button>
            } @else {
              <ion-button size="small" fill="outline" (click)="setOverride(ev.okey, { hidden: true })">
                <ion-icon slot="start" src="{{ 'eye-off' | svgIcon }}" aria-hidden="true" />{{ t.timeline_editor_hide() }}
              </ion-button>
            }
          </div>
          <okr-text-input [i18n]="linkI18n()" [value]="eventOverride().link" (valueChange)="setEventLink(ev.okey, $event)" [maxLength]="linkLength" [showHelper]="true" [readOnly]="false" />
          <okr-error-note [errors]="overrideErrors()" />
          @if (eventUrl() && eventUrl() !== eventOverride().link) {
            <div class="actions">
              <ion-button size="small" fill="outline" (click)="setOverride(ev.okey, { link: eventUrl() })">{{ t.timeline_editor_event_useUrl() }}</ion-button>
            </div>
          }
        </ion-card-content>
      </ion-card>
    } @else {
      <okr-section-panel [section]="section()" (sectionChange)="set($event)" [(showDetails)]="sectionDetails"
        [currentUser]="currentUser()" [roles]="roles()" [states]="states()" [allTags]="allTags()" [i18n]="t" [errors]="sectionErrors()">
      <!-- an error that no field below shows (an entry that is not selected), so that a missing save banner is never unexplained -->
      <ng-container ngProjectAs="[okrPanelErrors]">
        @for (error of rest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
      </ng-container>

      <ion-card>
        <ion-card-header><ion-card-title>{{ t.timeline_editor_source_title() }}</ion-card-title></ion-card-header>
        <ion-card-content class="ion-no-padding">
          <div class="row">
            <ion-segment [value]="config().source" [attr.aria-label]="t.timeline_editor_source_label()" (ionChange)="setSource($event.detail.value)">
              @for (source of sources; track source) {
                <ion-segment-button [value]="source"><ion-label>{{ sourceLabels()[source] }}</ion-label></ion-segment-button>
              }
            </ion-segment>
          </div>
          @if (isCalendar()) {
            <div class="actions">
              <ion-button size="small" fill="outline" (click)="pickCalendar.emit()">
                <ion-icon slot="start" src="{{ 'calendar' | svgIcon }}" aria-hidden="true" />{{ calendarName() || section().name || t.timeline_editor_calendar_select() }}
              </ion-button>
            </div>
            <div class="row"><okr-error-note [errors]="errorsFor('name')" /></div>
            @if (hiddenCount() > 0) {
              <div class="actions">
                <ion-note>{{ hiddenText() }}</ion-note>
                <ion-button size="small" fill="clear" (click)="showAll()">{{ t.timeline_editor_showAll() }}</ion-button>
              </div>
            }
          }
        </ion-card-content>
      </ion-card>

      <ion-card>
        <ion-card-header><ion-card-title>{{ t.timeline_editor_look_title() }}</ion-card-title></ion-card-header>
        <ion-card-content class="ion-no-padding">
          <div class="looks" role="group" [attr.aria-label]="t.timeline_editor_look_label()">
            @for (look of looks(); track look) {
              <button type="button" class="look" [attr.aria-pressed]="look === currentLook()" (click)="setLook(look)">
                <svg viewBox="0 0 96 56" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2">
                  @switch (look) {
                    @case ('a') {
                      <line x1="4" y1="44" x2="92" y2="44" />
                      <circle cx="16" cy="44" r="3" fill="currentColor" /><circle cx="40" cy="44" r="3" fill="currentColor" />
                      <circle cx="64" cy="44" r="3" fill="currentColor" /><circle cx="84" cy="44" r="3" fill="currentColor" />
                      <line x1="8" y1="30" x2="26" y2="30" /><line x1="30" y1="14" x2="50" y2="14" /><line x1="54" y1="30" x2="74" y2="30" /><line x1="74" y1="14" x2="92" y2="14" />
                    }
                    @case ('b') {
                      <line x1="4" y1="44" x2="92" y2="44" />
                      <circle cx="12" cy="44" r="3" fill="currentColor" /><circle cx="34" cy="44" r="3" fill="currentColor" />
                      <circle cx="56" cy="44" r="3" fill="currentColor" /><circle cx="78" cy="44" r="3" fill="currentColor" />
                      <line x1="12" y1="36" x2="30" y2="20" /><line x1="34" y1="36" x2="52" y2="20" /><line x1="56" y1="36" x2="74" y2="20" /><line x1="78" y1="36" x2="94" y2="22" />
                    }
                    @case ('c') {
                      <line x1="4" y1="28" x2="92" y2="28" />
                      <rect x="6" y="4" width="24" height="16" rx="2" /><rect x="36" y="36" width="24" height="16" rx="2" /><rect x="66" y="4" width="24" height="16" rx="2" />
                    }
                    @case ('d') {
                      <line x1="48" y1="2" x2="48" y2="54" />
                      <rect x="14" y="4" width="28" height="14" rx="2" /><rect x="54" y="21" width="28" height="14" rx="2" /><rect x="14" y="38" width="28" height="14" rx="2" />
                    }
                  }
                </svg>
                <span>{{ lookLabels()[look] }}</span>
              </button>
            }
          </div>
          <span class="field-label style-head">{{ t.timeline_editor_direction_label() }}</span>
          <div class="row">
            <ion-segment [value]="config().orientation" [attr.aria-label]="t.timeline_editor_direction_label()" (ionChange)="setOrientation($event.detail.value)">
              @for (value of orientations; track value) {
                <ion-segment-button [value]="value"><ion-label>{{ orientationLabels()[value] }}</ion-label></ion-segment-button>
              }
            </ion-segment>
          </div>
          <span class="field-label style-head">{{ t.timeline_editor_spacing_label() }}</span>
          <div class="row">
            <ion-segment [value]="config().spacing" [attr.aria-label]="t.timeline_editor_spacing_label()" (ionChange)="setSpacing($event.detail.value)">
              @for (value of spacings; track value) {
                <ion-segment-button [value]="value"><ion-label>{{ spacingLabels()[value] }}</ion-label></ion-segment-button>
              }
            </ion-segment>
          </div>
          @if (isCalendar()) {
            <span class="field-label style-head">{{ t.timeline_editor_labels_label() }}</span>
            <div class="row">
              <ion-segment [value]="config().labelLayout" [attr.aria-label]="t.timeline_editor_labels_label()" (ionChange)="setLabelLayout($event.detail.value)">
                @for (value of labelLayouts; track value) {
                  <ion-segment-button [value]="value"><ion-label>{{ labelLayoutLabels()[value] }}</ion-label></ion-segment-button>
                }
              </ion-segment>
            </div>
          }
        </ion-card-content>
      </ion-card>

      <ion-card>
        <ion-card-header><ion-card-title>{{ t.timeline_editor_font_title() }}</ion-card-title></ion-card-header>
        <ion-card-content class="ion-no-padding">
          <okr-string-select [i18n]="dateFormatI18n()" [selectedString]="config().dateFormat" (selectedStringChange)="setDateFormat($event)"
            [stringList]="dateFormats" [labels]="dateFormatLabels()" [readOnly]="false" />
          @for (style of styles; track style) {
            <span class="style-head">{{ style === 'dateStyle' ? t.timeline_editor_dateStyle_label() : t.timeline_editor_titleStyle_label() }}</span>
            <div class="row">
              <ion-segment [value]="config()[style].size" [attr.aria-label]="t.timeline_editor_size_label()" (ionChange)="setSize(style, $event.detail.value)">
                @for (size of sizes; track size) {
                  <ion-segment-button [value]="size"><ion-label>{{ size.toUpperCase() }}</ion-label></ion-segment-button>
                }
              </ion-segment>
              <okr-error-note [errors]="errorsFor(style + '.size')" />
            </div>
            <div class="swatches" role="group" [attr.aria-label]="t.timeline_editor_color_label()">
              @for (color of colors; track color) {
                <button type="button" class="swatch" [style.background]="swatch(color)" [title]="colorLabel(color)" [attr.aria-label]="colorLabel(color)"
                  [attr.aria-pressed]="config()[style].color === color" (click)="setColor(style, color)"></button>
              }
            </div>
            <div class="row"><okr-error-note [errors]="errorsFor(style + '.color')" /></div>
          }
        </ion-card-content>
      </ion-card>

      <ion-card>
        <ion-card-header><ion-card-title>{{ t.timeline_editor_axis_title() }}</ion-card-title></ion-card-header>
        <ion-card-content class="ion-no-padding">
          <okr-checkbox [i18n]="yearTicksI18n()" [checked]="config().yearTicks" (checkedChange)="change({ yearTicks: $event })" [showHelper]="true" [readOnly]="false" />
          <span class="style-head">{{ t.timeline_editor_axisColor_label() }}</span>
          <div class="swatches" role="group" [attr.aria-label]="t.timeline_editor_axisColor_label()">
            @for (color of colors; track color) {
              <button type="button" class="swatch" [style.background]="swatch(color)" [title]="colorLabel(color)" [attr.aria-label]="colorLabel(color)"
                [attr.aria-pressed]="config().axisColor === color" (click)="change({ axisColor: color })"></button>
            }
          </div>
          <div class="row"><okr-error-note [errors]="errorsFor('axisColor')" /></div>
        </ion-card-content>
      </ion-card>
      </okr-section-panel>
    }
  `,
})
export class TimelineEditorPanel {
  // inputs
  public readonly section = model.required<TimelineSection>();
  /** an entry id or an event key, selected in the canvas; undefined: the section itself */
  public readonly selectedKey = input<string | undefined>();
  /** the events of the chosen calendar, as the canvas read them */
  public readonly events = input<CalEventModel[]>([]);
  /** the name of the chosen calendar, if known */
  public readonly calendarName = input('');
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly allTags = input('');
  public readonly i18n = input.required<ArticleEditorI18n>();
  /** every error of the section, as `timelineSectionValidations(...).getErrors()` gives them */
  public readonly errors = input<SectionErrors>({});
  /** false in trial mode: no file is uploaded */
  public readonly uploads = input(true);
  public readonly storagePath = input.required<string>();
  /** takes the storage path of a picture uploaded for an entry; may be called when the panel shows something else */
  public readonly onUpload = input.required<(entryId: string, image: string) => void>();

  // outputs
  public readonly pickCalendar = output<void>();
  public readonly deselect = output<void>();

  // constants
  protected readonly sources = SOURCES;
  protected readonly orientations = ORIENTATIONS;
  protected readonly spacings = SPACINGS;
  protected readonly labelLayouts = LABEL_LAYOUTS;
  protected readonly dateFormats = DATE_FORMATS as string[];
  protected readonly sizes = SIZES;
  protected readonly colors = TIMELINE_COLORS;
  protected readonly styles = ['dateStyle', 'titleStyle'] as const;
  protected readonly titleLength = TIMELINE_TITLE_LENGTH;
  protected readonly subtitleLength = TIMELINE_SUBTITLE_LENGTH;
  protected readonly textLength = TIMELINE_TEXT_LENGTH;
  protected readonly linkLength = TIMELINE_LINK_LENGTH;

  // the section
  protected readonly config = computed<TimelineConfig>(() => this.section().properties);
  protected readonly isCalendar = computed(() => this.config().source === 'calendar');
  protected readonly looks = computed(() => LOOKS[this.config().source]);
  protected readonly currentLook = computed(() => lookOf(this.config()));

  // the selection
  private readonly entryIndex = computed(() => {
    const key = this.selectedKey();
    return key === undefined || this.isCalendar() ? -1 : this.config().entries.findIndex((e) => e.id === key);
  });
  protected readonly entry = computed<TimelineEntryBlock | undefined>(() => this.config().entries[this.entryIndex()]);
  protected readonly event = computed<CalEventModel | undefined>(() => {
    const key = this.selectedKey();
    return key === undefined || !this.isCalendar() ? undefined : this.events().find((e) => e.okey === key);
  });
  private readonly overrideIndex = computed(() => this.config().eventOverrides.findIndex((o) => o.eventKey === this.event()?.okey));
  protected readonly eventOverride = computed<TimelineEventOverride>(() =>
    this.config().eventOverrides[this.overrideIndex()] ?? { eventKey: this.event()?.okey ?? '', hidden: false, link: '' });
  protected readonly eventUrl = computed(() => (this.event()?.url ?? '').trim());
  protected readonly eventDate = computed(() => {
    const date = this.event()?.startDate ?? '';
    return /^\d{8}$/.test(date) ? `${date.slice(6, 8)}.${date.slice(4, 6)}.${date.slice(0, 4)}` : date;
  });
  protected readonly entryImages = computed<ImageConfig[]>(() => {
    const e = this.entry();
    return e?.image ? [{ ...IMAGE_CONFIG_SHAPE, label: '', url: e.image, altText: e.imageAlt, actionUrl: '', overlay: '' }] : [];
  });
  /** captured with the id of the entry: the picture belongs to it, whatever is selected when it arrives */
  protected readonly uploadTarget = computed<ImageUploadTarget | undefined>(() => {
    const id = this.entry()?.id;
    if (id === undefined) return undefined;
    const send = this.onUpload();
    return {
      added: (images) => { if (images[0]?.url) send(id, images[0].url); },
      details: () => undefined,
    };
  });

  /** how many events of the calendar this section hides */
  protected readonly hiddenCount = computed(() => {
    const keys = new Set(this.events().map((e) => e.okey));
    return this.config().eventOverrides.filter((o) => o.hidden && keys.has(o.eventKey)).length;
  });
  protected readonly hiddenText = computed(() => fill(this.i18n().timeline_editor_hiddenCount(), { count: String(this.hiddenCount()) }));
  protected readonly regionLabel = computed(() => this.entry() ? this.i18n().timeline_editor_entry_heading()
    : this.event() ? this.i18n().timeline_editor_event_heading() : this.i18n().timeline_editor_title_edit());
  /** the toggle in the head of «Abschnitt»: type and key, tags and notes */
  protected readonly sectionDetails = signal(false);

  // errors: every one stands in exactly one place
  private readonly shown = computed(() => [...SECTION_PANEL_FIELDS, 'dateStyle.', 'titleStyle.', 'axisColor']);
  private readonly fieldErrors = computed(() => pickErrors(this.errors(), this.shown()));
  /** the calendar key is chosen in «Quelle»: its error stands there, not behind the toggle */
  protected readonly sectionErrors = computed(() => {
    const errors = { ...this.fieldErrors() };
    if (this.isCalendar()) delete errors['name'];
    return errors;
  });
  protected readonly rest = computed(() => restErrors(this.errors(), this.shown()));

  // labels
  protected readonly sourceLabels = computed<Record<TimelineConfig['source'], string>>(() => ({
    calendar: this.i18n().timeline_editor_source_calendar(), entries: this.i18n().timeline_editor_source_entries(),
  }));
  protected readonly lookLabels = computed<Record<TimelineLook, string>>(() => ({
    a: this.i18n().timeline_editor_look_a(), b: this.i18n().timeline_editor_look_b(), c: this.i18n().timeline_editor_look_c(), d: this.i18n().timeline_editor_look_d(),
  }));
  protected readonly orientationLabels = computed<Record<TimelineConfig['orientation'], string>>(() => ({
    horizontal: this.i18n().timeline_editor_direction_horizontal(), vertical: this.i18n().timeline_editor_direction_vertical(),
  }));
  protected readonly spacingLabels = computed<Record<TimelineSpacing, string>>(() => ({
    proportional: this.i18n().timeline_editor_spacing_proportional(), even: this.i18n().timeline_editor_spacing_even(),
  }));
  protected readonly labelLayoutLabels = computed<Record<TimelineLabelLayout, string>>(() => ({
    row: this.i18n().timeline_editor_labels_row(), stagger: this.i18n().timeline_editor_labels_stagger(), angled: this.i18n().timeline_editor_labels_angled(),
  }));
  protected readonly dateFormatLabels = computed(() => [
    this.i18n().timeline_editor_dateFormat_dayMonth(), this.i18n().timeline_editor_dateFormat_dayMonthYear(),
    this.i18n().timeline_editor_dateFormat_monthYear(), this.i18n().timeline_editor_dateFormat_year(),
  ]);
  private readonly colorLabels = computed<Partial<Record<ColorIonic, string>>>(() => ({
    [ColorIonic.Primary]: this.i18n().timeline_editor_color_primary(), [ColorIonic.Secondary]: this.i18n().timeline_editor_color_secondary(),
    [ColorIonic.Tertiary]: this.i18n().timeline_editor_color_tertiary(), [ColorIonic.Success]: this.i18n().timeline_editor_color_success(),
    [ColorIonic.Warning]: this.i18n().timeline_editor_color_warning(), [ColorIonic.Danger]: this.i18n().timeline_editor_color_danger(),
    [ColorIonic.Dark]: this.i18n().timeline_editor_color_dark(), [ColorIonic.Medium]: this.i18n().timeline_editor_color_medium(),
  }));

  // field texts
  protected readonly dateI18n = computed<DateInputI18n>(() => ({
    name: 'date', label: this.i18n().timeline_editor_entry_date_label(), placeholder: '', helper: this.i18n().timeline_editor_entry_date_helper(),
  }));
  protected readonly entryTitleI18n = computed<TextInputI18n>(() => ({ name: 'title', label: this.i18n().timeline_editor_entry_title_label(), placeholder: '', helper: '' }));
  protected readonly entrySubtitleI18n = computed<TextInputI18n>(() => ({ name: 'subtitle', label: this.i18n().timeline_editor_entry_subtitle_label(), placeholder: '', helper: '' }));
  protected readonly entryTextI18n = computed<TextareaInputI18n>(() => ({ name: 'text', label: this.i18n().timeline_editor_entry_text_label(), placeholder: '' }));
  protected readonly imageAltI18n = computed<TextInputI18n>(() => ({
    name: 'imageAlt', label: this.i18n().timeline_editor_entry_imageAlt_label(), placeholder: '', helper: this.i18n().timeline_editor_entry_imageAlt_helper(),
  }));
  protected readonly linkI18n = computed<TextInputI18n>(() => ({
    name: 'link', label: this.i18n().timeline_editor_link_label(), placeholder: this.i18n().timeline_editor_link_placeholder(), helper: this.i18n().timeline_editor_link_helper(),
  }));
  protected readonly dateFormatI18n = computed<StringSelectI18n>(() => ({ name: 'dateFormat', label: this.i18n().timeline_editor_dateFormat_label() }));
  protected readonly yearTicksI18n = computed<CheckboxI18n>(() => ({
    name: 'yearTicks', label: this.i18n().timeline_editor_yearTicks_label(), helper: this.i18n().timeline_editor_yearTicks_helper(),
  }));

  /************************************** changes *********************************************** */
  protected set(section: SectionModel | TimelineSection): void {
    if (!isSameValue(section, this.section())) this.section.set(section as TimelineSection);
  }

  protected change(patch: Partial<TimelineConfig>): void {
    this.set({ ...this.section(), properties: { ...this.config(), ...patch } });
  }

  /** Keeps the other source's list: it is dropped on save (spec 1.211 §7.4). */
  protected setSource(value: unknown): void {
    if (SOURCES.includes(value as TimelineConfig['source']) && value !== this.config().source) this.change({ source: value as TimelineConfig['source'] });
  }

  /** A look never switches the source: A / B set the direction and the labels, C / D the direction. */
  protected setLook(look: TimelineLook): void {
    if (!this.looks().includes(look)) return;
    switch (look) {
      case 'a': return this.change({ orientation: 'horizontal', labelLayout: 'stagger' });
      case 'b': return this.change({ orientation: 'horizontal', labelLayout: 'angled' });
      case 'c': return this.change({ orientation: 'horizontal' });
      case 'd': return this.change({ orientation: 'vertical' });
    }
  }

  protected setOrientation(value: unknown): void {
    if (ORIENTATIONS.includes(value as TimelineConfig['orientation'])) this.change({ orientation: value as TimelineConfig['orientation'] });
  }

  protected setSpacing(value: unknown): void {
    if (SPACINGS.includes(value as TimelineSpacing)) this.change({ spacing: value as TimelineSpacing });
  }

  protected setLabelLayout(value: unknown): void {
    if (LABEL_LAYOUTS.includes(value as TimelineLabelLayout)) this.change({ labelLayout: value as TimelineLabelLayout });
  }

  protected setDateFormat(value: string): void {
    if (DATE_FORMATS.includes(value as TimelineDateFormat)) this.change({ dateFormat: value as TimelineDateFormat });
  }

  protected setSize(style: 'dateStyle' | 'titleStyle', value: unknown): void {
    if (SIZES.includes(value as TimelineTextSize)) this.setStyle(style, { size: value as TimelineTextSize });
  }

  protected setColor(style: 'dateStyle' | 'titleStyle', color: ColorIonic): void {
    this.setStyle(style, { color });
  }

  private setStyle(style: 'dateStyle' | 'titleStyle', patch: Partial<TimelineTextStyle>): void {
    const next = { ...this.config()[style], ...patch };
    this.change(style === 'dateStyle' ? { dateStyle: next } : { titleStyle: next });
  }

  protected setEntry(id: string, patch: Partial<TimelineEntryBlock>): void {
    const entries = this.config().entries;
    const index = entries.findIndex((e) => e.id === id);
    if (index < 0 || Object.entries(patch).every(([key, value]) => entries[index][key as keyof TimelineEntryBlock] === value)) return;
    this.change({ entries: entries.map((e, i) => (i === index ? { ...e, ...patch } : e)) });
  }

  protected setEntryText(id: string, field: EntryText, value: string): void {
    this.setEntry(id, { [field]: value } as Partial<TimelineEntryBlock>);
  }

  /** the list holds one picture; none = no picture */
  protected setImage(id: string, images: ImageConfig[]): void {
    this.setEntry(id, { image: images[0]?.url ?? '' });
  }

  /** The entry is gone then: the panel shows the section. */
  protected removeEntry(id: string): void {
    this.change({ entries: this.config().entries.filter((e) => e.id !== id) });
    this.deselect.emit();
  }

  /** A row that hides and links nothing stays until the save drops it, so that typing a link keeps its place. */
  protected setOverride(eventKey: string, patch: Partial<TimelineEventOverride>): void {
    const overrides = this.config().eventOverrides;
    const index = overrides.findIndex((o) => o.eventKey === eventKey);
    const next = { ...(overrides[index] ?? { eventKey, hidden: false, link: '' }), ...patch };
    this.change({ eventOverrides: index < 0 ? [...overrides, next] : overrides.map((o, i) => (i === index ? next : o)) });
  }

  protected setEventLink(eventKey: string, link: string): void {
    if (this.eventOverride().link !== link) this.setOverride(eventKey, { link });
  }

  protected showAll(): void {
    this.change({ eventOverrides: this.config().eventOverrides.map((o) => (o.hidden ? { ...o, hidden: false } : o)) });
  }

  /************************************** texts *********************************************** */
  protected swatch(color: ColorIonic): string {
    return `var(--ion-color-${timelineColorName(color)})`;
  }

  protected colorLabel(color: ColorIonic): string {
    return this.colorLabels()[color] ?? '';
  }

  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }

  protected entryErrors(field: keyof TimelineEntryBlock): string[] {
    return getFieldErrors(this.errors(), `entries.${this.entryIndex()}.${field}`);
  }

  protected overrideErrors(): string[] {
    return getFieldErrors(this.errors(), `eventOverrides.${this.overrideIndex()}.link`);
  }
}
