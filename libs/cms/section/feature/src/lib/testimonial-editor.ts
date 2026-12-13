import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import {
  IonButton, IonCard, IonCardContent, IonIcon, IonItem, IonLabel, IonNote, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonToggle,
} from '@ionic/angular';

import { ArticleHeaderEdit, historyKey, type ArticleHeaderChange } from '@okr/cms-article-feature';
import { SECTION_PANEL_FIELDS, SectionPanel, TestimonialEntryPanel } from '@okr/cms-section-ui';
import {
  ARTICLE_EDITOR_I18N_KEYS, createHistory, record, redo, restErrors, SECTION_I18N_KEYS, TESTIMONIAL_EDITOR_I18N_KEYS, testimonialColumns,
  testimonialEntryIndex, undo, validateSection, withTestimonialDefaults,
  type ArticlePreviewDevice, type EditorHistory, type SectionErrors, type TestimonialEditorI18n,
} from '@okr/cms-section-util';
import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel, SectionModel, TestimonialConfig, TestimonialEntry, TestimonialSection, UserModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, EditorPanelWidth, PanelWidthToggle } from '@okr/shared-ui';

type Device = Exclude<ArticlePreviewDevice, 'auto'>;
const DEVICES: readonly Device[] = ['mobile', 'tablet', 'desktop'];
const DEVICE_WIDTHS: Record<Device, string> = { mobile: '390px', tablet: '768px', desktop: '100%' };
const COLUMNS = [1, 2, 3, 4];
const EMPTY_ENTRY: TestimonialEntry = { quote: '', authorName: '', authorRole: '', imageUrl: '', detail: '', link: '' };

/**
 * The testimonial editor (spec 1.202 §3.1), a part editor: a toolbar (devices, undo, redo), the voices as readers see them, and a
 * panel. Title, subtitle and intro are typed in place. A click on a voice selects it and the panel shows its quote and person
 * (`okr-testimonial-entry-panel`); «Stimme hinzufügen» adds one and selects it. With nothing selected the panel shows «Abschnitt»
 * and the look of the voices (grid or carousel; the columns behind «Erweitert»). One toggle («Erweitert») serves both panels.
 *
 * It edits `formData` of `SectionEditModal`, which saves (change confirmation) as for every other section. The undo history is its
 * own; a change from outside (the modal's «Abbrechen») is a step too.
 */
@Component({
  selector: 'okr-testimonial-editor',
  standalone: true,
  imports: [
    PanelWidthToggle, ArticleHeaderEdit, ErrorNote, NgTemplateOutlet, SectionPanel, SvgIconPipe, TestimonialEntryPanel,
    IonButton, IonCard, IonCardContent, IonIcon, IonItem, IonLabel, IonNote, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonToggle,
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

    /* the voices, drawn as okr-testimonial-section draws them */
    .grid { display: grid; gap: 16px; grid-template-columns: repeat(var(--cols, 3), 1fr); }
    .carousel { display: flex; gap: 16px; overflow-x: auto; scroll-snap-type: x mandatory; padding-bottom: 8px; }
    .carousel > .voice { flex: 0 0 320px; scroll-snap-align: start; }
    .page.narrow .grid { grid-template-columns: 1fr; }
    .page.narrow .carousel > .voice { flex-basis: 85%; }
    .voice { margin: 0; padding: 16px; border-radius: 8px; background: var(--ion-color-light); color: var(--ion-color-light-contrast);
      cursor: pointer; outline: 1px dashed transparent; text-align: start; font: inherit; border: 0; }
    .voice:hover { outline-color: color-mix(in srgb, var(--ion-color-primary) 40%, transparent); }
    .voice.selected { outline: 2px solid var(--ion-color-primary); }
    .voice.invalid { outline: 1px dashed var(--ion-color-danger); }
    .voice.selected.invalid { outline: 2px solid var(--ion-color-danger); }
    .quote { display: block; margin: 0 0 12px; font-size: 1.15rem; line-height: 1.5; font-style: italic; }
    .person { display: flex; align-items: center; gap: 12px; }
    .person img { width: 48px; height: 48px; border-radius: 50%; object-fit: cover; }
    .author { font-weight: 600; }
    .role { display: block; font-size: 0.85rem; font-weight: 400; opacity: 0.75; }
    .missing { opacity: 0.5; }
    .more { display: block; margin-top: 12px; color: var(--ion-color-primary); font-size: 0.9rem; }
    .add { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 120px; padding: 16px; border-radius: 8px;
      font: inherit; color: var(--ion-color-primary); background: transparent; border: 2px dashed color-mix(in srgb, var(--ion-color-primary) 40%, transparent); cursor: pointer; }
    .carousel > .add { flex: 0 0 200px; }
    .add:hover { border-color: var(--ion-color-primary); }
    .empty { display: block; margin: 0 0 12px; }
    .hint { display: block; margin: 12px 4px 0; font-size: 0.85rem; }

    .panel { flex: none; width: 360px; overflow: auto; overscroll-behavior: contain; padding-bottom: 24px; border-inline-start: 1px solid var(--ion-color-light-shade); background: var(--ion-background-color, #fff); }

    /* the settings panel at half the width (okr-panel-width-toggle), side by side only */

    @media (width >= 1024px) { .panel.wide { width: 50%; } }
    .panel-head { display: flex; align-items: center; gap: 4px; padding: 12px 16px 0; }
    .panel-head h2 { flex: 1; margin: 0; font-size: 1.1rem; font-weight: 600; }
    .look-title { display: block; margin: 0 0 4px; font-weight: 600; }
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
        <div class="page" [class.narrow]="device() === 'mobile'" [style.max-width]="deviceWidth()">
          <ion-card>
            <okr-article-header-edit [title]="section().title ?? ''" [subTitle]="section().subTitle ?? ''" [intro]="section().intro ?? ''" [introPosition]="section().introPosition ?? 'below'"
              [titlePlaceholder]="t.article_editor_canvas_titlePlaceholder()" [subTitlePlaceholder]="t.article_editor_canvas_subTitlePlaceholder()"
              [introPlaceholder]="t.article_editor_canvas_introPlaceholder()" (headerChange)="onHeaderChange($event)" />
            <ion-card-content>
              @if (entries().length === 0) { <ion-note class="empty">{{ t.testimonial_editor_canvas_empty() }}</ion-note> }
              <div [class]="carousel() ? 'carousel' : 'grid'" [style.--cols]="columns()">
                @for (entry of entries(); track $index) {
                  <button type="button" class="voice" [class.selected]="selected() === $index" [class.invalid]="invalidEntries().has($index)"
                    [attr.aria-pressed]="selected() === $index" [attr.aria-label]="selectLabel(entry)" (click)="select($index)">
                    <span class="quote" [class.missing]="!entry.quote.trim()">{{ entry.quote.trim() || t.testimonial_editor_canvas_noQuote() }}</span>
                    <span class="person">
                      @if (entry.imageUrl) { <img [src]="entry.imageUrl" alt="" loading="lazy" /> }
                      <span class="author" [class.missing]="!entry.authorName.trim()">
                        {{ entry.authorName.trim() || t.testimonial_editor_canvas_noAuthor() }}
                        @if (entry.authorRole) { <span class="role">{{ entry.authorRole }}</span> }
                      </span>
                    </span>
                    @if (entry.detail) { <span class="more">{{ t.testimonial_more() }}</span> }
                    @if (entry.link) { <span class="more">{{ t.testimonial_link() }}</span> }
                  </button>
                }
                <button type="button" class="add" (click)="addEntry()"><ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />{{ t.testimonial_editor_canvas_add() }}</button>
              </div>
            </ion-card-content>
          </ion-card>
          <ion-note class="hint">{{ t.testimonial_editor_canvas_hint() }}</ion-note>
        </div>
      </div>

      <div class="panel" [class.wide]="panelWidth.wide()" role="region" [attr.aria-label]="t.testimonial_editor_panel_label()">
        @if (selectedEntry(); as entry) {
          <div class="panel-head">
            <ion-button fill="clear" size="small" [title]="t.testimonial_editor_panel_back()" [attr.aria-label]="t.testimonial_editor_panel_back()" (click)="select(undefined)">
              <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />
            </ion-button>
            <h2>{{ t.testimonial_editor_panel_entry() }}</h2>
            <ion-button fill="clear" size="small" [title]="t.form_advanced_label()" [attr.aria-label]="t.form_advanced_label()"
              [attr.aria-pressed]="advanced()" (click)="advanced.set(!advanced())">
              <ion-icon slot="icon-only" src="{{ (advanced() ? 'toggle' : 'toggle-off') | svgIcon }}" aria-hidden="true" />
            </ion-button>
          </div>
          <ng-container [ngTemplateOutlet]="restErrors" />
          <okr-testimonial-entry-panel [entry]="entry" [index]="selected() ?? 0" [count]="entries().length" [advanced]="advanced()"
            [errors]="errors()" [i18n]="t" (entryChange)="setEntry($event)" (move)="moveEntry($event)" (remove)="removeEntry()" />
        } @else {
          <okr-section-panel [section]="section()" (sectionChange)="setSection($event)" [(showDetails)]="advanced"
            [currentUser]="currentUser()" [roles]="roles()" [states]="states()" [allTags]="allTags()" [i18n]="t" [errors]="errors()">
            <ng-container ngProjectAs="[okrPanelErrors]"><ng-container [ngTemplateOutlet]="restErrors" /></ng-container>
            <ion-card>
              <ion-card-content>
                <span class="look-title">{{ t.testimonial_editor_panel_look() }}</span>
                <ion-item lines="none">
                  <ion-toggle [checked]="carousel()" (ionChange)="setConfig({ layout: $event.detail.checked ? 'carousel' : 'grid' }, 'layout')">
                    {{ t.testimonial_carousel_label() }}
                  </ion-toggle>
                </ion-item>
                <ion-note>{{ t.testimonial_carousel_helper() }}</ion-note>
                <okr-error-note [errors]="errorsFor('testimonial.layout')" />
                @if (!carousel() && (advanced() || errorsFor('testimonial.columns').length > 0)) {
                  <ion-item lines="none">
                    <ion-select [label]="t.testimonial_columns_label()" labelPlacement="stacked" interface="popover"
                      [value]="columns()" (ionChange)="setColumns($event.detail.value)">
                      @for (n of columnChoices; track n) { <ion-select-option [value]="n">{{ n }}</ion-select-option> }
                    </ion-select>
                  </ion-item>
                  <ion-note>{{ t.testimonial_columns_helper() }}</ion-note>
                  <okr-error-note [errors]="errorsFor('testimonial.columns')" />
                }
              </ion-card-content>
            </ion-card>
          </okr-section-panel>
        }
      </div>
      <!-- errors that no field of this panel shows, so that a missing save banner is never unexplained -->
      <ng-template #restErrors>
        @if (rest().length > 0) {
          <div class="rest">
            <ion-note>{{ t.testimonial_editor_panel_errors() }}</ion-note>
            @for (error of rest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
          </div>
        }
      </ng-template>
    </div>
  `,
})
export class TestimonialEditor {
  protected readonly panelWidth = inject(EditorPanelWidth);
  private readonly i18nService = inject(I18nService);

  // inputs
  public readonly formData = model.required<TestimonialSection>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();
  public readonly allTags = input('');

  // outputs
  public readonly valid = output<boolean>();

  protected readonly i18n = this.i18nService.translateAll({ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS, ...TESTIMONIAL_EDITOR_I18N_KEYS }) as TestimonialEditorI18n;
  protected readonly devices = DEVICES;
  protected readonly columnChoices = COLUMNS;

  // the section
  protected readonly section = computed(() => this.formData());
  protected readonly config = computed(() => withTestimonialDefaults(this.section().properties));
  /** every entry, also an unfinished one (the section itself leaves those out) */
  protected readonly entries = computed(() => this.config().entries.map((entry) => ({ ...EMPTY_ENTRY, ...entry })));
  protected readonly carousel = computed(() => this.config().layout === 'carousel');
  protected readonly columns = computed(() => testimonialColumns(this.config().columns));

  // selection: the index of the selected voice, undefined = the section
  protected readonly selected = signal<number | undefined>(undefined);
  protected readonly selectedEntry = computed(() => {
    const index = this.selected();
    return index === undefined ? undefined : this.entries()[index];
  });

  // devices
  protected readonly device = signal<Device>('desktop');
  protected readonly deviceWidth = computed(() => DEVICE_WIDTHS[this.device()]);
  protected readonly deviceLabels = computed<Record<Device, string>>(() => ({
    mobile: this.i18n.article_editor_device_mobile(), tablet: this.i18n.article_editor_device_tablet(), desktop: this.i18n.article_editor_device_desktop(),
  }));

  /** «Erweitert», the toggle in the head of both panels: off when the editor opens */
  protected readonly advanced = signal(false);

  // errors: one run of the section's suite for panel and save
  private readonly result = computed(() => validateSection(this.section()));
  protected readonly errors = computed(() => this.result().getErrors() as SectionErrors);
  /** the voices with an error, marked on the canvas */
  protected readonly invalidEntries = computed(() => new Set(Object.keys(this.errors()).map(testimonialEntryIndex).filter((i): i is number => i !== undefined)));
  /** what neither panel shows now: the fields of «Abschnitt» and the look, or those of the selected voice */
  protected readonly rest = computed(() => {
    const index = this.selected();
    const shown = index === undefined ? [...SECTION_PANEL_FIELDS, 'testimonial.layout', 'testimonial.columns'] : [`testimonial.i${index}.`];
    return restErrors(this.errors(), shown);
  });

  // undo history
  /** starts with the first value of `formData` (a model has none while the component is created) */
  protected readonly history = signal<EditorHistory<TestimonialSection | undefined>>(createHistory<TestimonialSection | undefined>(undefined));

  constructor() {
    effect(() => this.valid.emit(this.result().isValid()));
    // a change from outside (the modal's «Abbrechen») is a step that can be undone
    effect(() => {
      const current = this.formData();
      untracked(() => {
        const history = this.history();
        if (history.present === undefined) this.history.set(createHistory<TestimonialSection | undefined>(current));
        else if (current !== history.present) this.history.set(record(history, current));
      });
    });
    // a voice that is gone (undo, «Abbrechen») is no longer selected
    effect(() => {
      const count = this.entries().length;
      untracked(() => {
        const index = this.selected();
        if (index !== undefined && index >= count) this.selected.set(undefined);
      });
    });
  }

  /************************************** changes *********************************************** */
  /** `tag`: typing into the same field within a pause makes one step */
  private change(next: TestimonialSection, tag?: string): void {
    this.history.update((h) => record(h, next, { tag }));
    this.formData.set(next);
  }

  private setEntries(entries: TestimonialEntry[], tag?: string): void {
    this.setConfig({ entries }, tag);
  }

  protected setConfig(patch: Partial<TestimonialConfig>, tag?: string): void {
    this.change({ ...this.section(), properties: { ...this.config(), ...patch } }, tag);
  }

  protected setColumns(value: unknown): void {
    const columns = Number(value);
    if (Number.isInteger(columns) && columns !== this.columns()) this.setConfig({ columns }, 'columns');
  }

  protected setSection(section: SectionModel): void {
    if (section !== this.section()) this.change(section as TestimonialSection, 'section');
  }

  protected onHeaderChange({ field, value }: ArticleHeaderChange): void {
    this.change({ ...this.section(), [field]: value }, field);
  }

  protected select(index: number | undefined): void {
    this.selected.set(index);
  }

  protected addEntry(): void {
    this.setEntries([...this.entries(), { ...EMPTY_ENTRY }]);
    this.selected.set(this.entries().length - 1);
  }

  protected setEntry(entry: TestimonialEntry): void {
    const index = this.selected();
    if (index === undefined) return;
    this.setEntries(this.entries().map((e, i) => (i === index ? entry : e)), `entry${index}`);
  }

  protected moveEntry(by: -1 | 1): void {
    const index = this.selected();
    const to = (index ?? -1) + by;
    if (index === undefined || to < 0 || to >= this.entries().length) return;
    const entries = [...this.entries()];
    [entries[index], entries[to]] = [entries[to], entries[index]];
    this.setEntries(entries);
    this.selected.set(to);
  }

  protected removeEntry(): void {
    const index = this.selected();
    if (index === undefined) return;
    this.selected.set(undefined);
    this.setEntries(this.entries().filter((_, i) => i !== index));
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
    if (target?.closest('input, textarea, ion-input, ion-textarea, ion-select, [contenteditable]')) return;
    event.preventDefault();
    this.step(key);
  }

  protected chooseDevice(value: unknown): void {
    const device = DEVICES.find((d) => d === value);
    if (device) this.device.set(device);
  }

  protected errorsFor(field: string): string[] {
    return this.errors()[field] ?? [];
  }

  protected selectLabel(entry: TestimonialEntry): string {
    return this.i18n.testimonial_editor_canvas_select().replace('{name}', entry.authorName.trim() || this.i18n.testimonial_editor_canvas_noAuthor());
  }
}
