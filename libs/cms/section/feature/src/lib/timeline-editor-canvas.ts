import { Component, computed, effect, inject, input, output, untracked } from '@angular/core';
import { IonButton, IonIcon } from '@ionic/angular';

import { ArticleHeaderEdit, type ArticleHeaderChange } from '@okr/cms-article-feature';
import { TimelineWidget } from '@okr/cms-section-ui';
import { ARTICLE_PROFILE, formatTimelineDate, timelineItems, type ArticleEditorI18n, type ArticlePreviewDevice, type TimelineItem } from '@okr/cms-section-util';
import type { CalEventModel, TimelineConfig, TimelineEventOverride, TimelineSection } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { fill } from '@okr/shared-util-core';

import { CalendarStore } from './calendar-section.store';

/**
 * The canvas of the Zeitstrahl block editor (spec 1.211 §7.3): the section drawn by the reader's own `okr-timeline-widget`, from the
 * edited (unsaved) config, in editor mode: every entry is a block that can be selected, hidden events stay in place, faded. The selected
 * one gets a frame above the drawing: «Löschen» for a hand-written entry, «Ausblenden» / «Wieder zeigen» for an event. «+» adds an entry.
 * Esc deselects. Title, subtitle and intro are typed in place, as in the article editor (`okr-article-header-edit`).
 *
 * It holds its own `CalendarStore`; what the editor needs of it is public below. Only reachable through the lazily loaded editor.
 */
@Component({
  selector: 'okr-timeline-editor-canvas',
  standalone: true,
  imports: [ArticleHeaderEdit, TimelineWidget, SvgIconPipe, IonButton, IonIcon],
  providers: [CalendarStore],
  host: { '(keydown)': 'onKeydown($event)' },
  styles: [`
    :host { display: block; overflow: auto; overscroll-behavior: contain; background: var(--ion-color-light, #f4f5f8); }
    .stage { margin: 16px auto; padding: 8px 0 16px; background: var(--ion-background-color, #fff); color: var(--ion-text-color, #000); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12); }
    .stage.auto { margin: 0; box-shadow: none; }
    .drawing { padding: 8px 16px; }
    .frame { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 0 16px; padding: 4px 8px;
      border: 2px solid var(--ion-color-primary); border-radius: 6px; background: var(--ion-background-color, #fff); }
    .frame .name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 0.9rem; }
    .frame ion-button { margin: 0; }
    .add { display: flex; align-items: center; gap: 8px; padding: 0 8px; }
  `],
  template: `
    @let t = i18n();
    @let s = section();
    <div class="stage" [class.auto]="device() === 'auto'" [style.max-width.px]="width()">
      <!-- typed in place; an empty one shows its name, readers do not see it -->
      <okr-article-header-edit [title]="s.title" [subTitle]="s.subTitle" [intro]="s.intro ?? ''" [introPosition]="s.introPosition ?? 'below'"
        [titlePlaceholder]="t.article_editor_canvas_titlePlaceholder()" [subTitlePlaceholder]="t.article_editor_canvas_subTitlePlaceholder()"
        [introPlaceholder]="t.article_editor_canvas_introPlaceholder()" (focusin)="selectItem.emit(undefined)" (headerChange)="headerChange.emit($event)" />
      @if (selected(); as item) {
        <div class="frame" role="toolbar" [attr.aria-label]="frameLabel(item)">
          <span class="name">{{ itemName(item) }}</span>
          @if (isEntries()) {
            <ion-button size="small" fill="outline" color="danger" (click)="remove(item.key)">
              <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" aria-hidden="true" />{{ t.timeline_editor_delete() }}
            </ion-button>
          } @else if (item.hidden) {
            <ion-button size="small" fill="outline" (click)="setHidden(item.key, false)">
              <ion-icon slot="start" src="{{ 'eye-on' | svgIcon }}" aria-hidden="true" />{{ t.timeline_editor_show() }}
            </ion-button>
          } @else {
            <ion-button size="small" fill="outline" (click)="setHidden(item.key, true)">
              <ion-icon slot="start" src="{{ 'eye-off' | svgIcon }}" aria-hidden="true" />{{ t.timeline_editor_hide() }}
            </ion-button>
          }
        </div>
      }
      <div class="drawing">
        <okr-timeline-widget [config]="config()" [items]="items()" [editor]="true" [selectedKey]="selectedKey()" [emptyText]="emptyText()"
          [listLabel]="t.timeline_list_label()" (selectItem)="selectItem.emit($event)" />
      </div>
      @if (isEntries()) {
        <div class="add">
          <ion-button fill="clear" [title]="t.timeline_editor_add()" [attr.aria-label]="t.timeline_editor_add()" (click)="add.emit()">
            <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}" aria-hidden="true" />
          </ion-button>
        </div>
      }
    </div>
  `,
})
export class TimelineEditorCanvas {
  private readonly store = inject(CalendarStore);

  // inputs
  /** the edited section, not saved yet */
  public readonly section = input.required<TimelineSection>();
  public readonly selectedKey = input<string | undefined>();
  /** 'auto' on a phone: the whole width */
  public readonly device = input<ArticlePreviewDevice>('desktop');
  public readonly i18n = input.required<ArticleEditorI18n>();

  // outputs
  /** an item was selected, or nothing (Esc, a click on the empty track) */
  public readonly selectItem = output<string | undefined>();
  /** a change made in the canvas (remove, hide, show) */
  public readonly configChange = output<TimelineConfig>();
  /** title, subtitle or intro typed in the canvas */
  public readonly headerChange = output<ArticleHeaderChange>();
  /** «+»: add a hand-written entry */
  public readonly add = output<void>();

  // for the editor
  // The editor reads these through a view query, so they may be read before this component has its inputs: they must not read
  // `section` (NG0950, a required input read too early). The editor decides from its own section whether they count.
  /** the events the store has read, whatever the source */
  public readonly storeEvents = computed<CalEventModel[]>(() => this.store.calevents());
  /** while the store reads events */
  public readonly storeLoading = computed(() => this.store.isLoading());
  /** every calendar the store knows, to name the chosen one */
  public readonly storeCalendars = computed(() => this.store.allCalendars());

  // reads `section`: only once the inputs are set (the save, the template of this component)
  /** the events of the chosen calendar; [] for hand-written entries */
  public readonly events = computed<CalEventModel[]>(() => this.isEntries() ? [] : this.store.calevents());
  /** the keys of those events: overrides of other keys are dropped on save */
  public readonly eventKeys = computed(() => this.events().map((e) => e.okey));

  protected readonly config = computed<TimelineConfig>(() => this.section().properties);
  protected readonly isEntries = computed(() => this.config().source === 'entries');
  protected readonly items = computed<TimelineItem[]>(() => timelineItems(this.config(), this.events(), true));
  protected readonly selected = computed(() => this.items().find((item) => item.key === this.selectedKey()));
  protected readonly emptyText = computed(() => this.isEntries() ? this.i18n().timeline_entries_empty() : this.i18n().timeline_empty());
  protected readonly width = computed(() => this.device() === 'auto' ? null : ARTICLE_PROFILE.width[this.device()] ?? null);
  /** the calendar to read: none for hand-written entries */
  private readonly calendarName = computed(() => this.isEntries() ? undefined : this.section().name || undefined);

  constructor() {
    effect(() => {
      const calendarName = this.calendarName();
      untracked(() => this.store.setConfig(calendarName, undefined, true, true));
    });
  }

  protected itemName(item: TimelineItem): string {
    return [formatTimelineDate(item.date, 'dayMonthYear'), item.title].filter((part) => !!part).join(' ');
  }

  protected frameLabel(item: TimelineItem): string {
    return fill(this.i18n().timeline_editor_frame(), { name: this.itemName(item) });
  }

  // ------------------------------------------------------- changes -------------------------------------------------------

  protected remove(id: string): void {
    this.configChange.emit({ ...this.config(), entries: this.config().entries.filter((e) => e.id !== id) });
    this.selectItem.emit(undefined);
  }

  /** A shown event keeps its row (it may hold a link); the save drops rows that change nothing. */
  protected setHidden(eventKey: string, hidden: boolean): void {
    const overrides = this.config().eventOverrides;
    const index = overrides.findIndex((o) => o.eventKey === eventKey);
    const next: TimelineEventOverride = { ...(overrides[index] ?? { eventKey, hidden: false, link: '' }), hidden };
    this.configChange.emit({ ...this.config(), eventOverrides: index < 0 ? [...overrides, next] : overrides.map((o, i) => (i === index ? next : o)) });
  }

  /** Esc deselects and does not close the editor. */
  protected onKeydown(event: KeyboardEvent): void {
    // keys typed into the title, subtitle or intro belong to the text
    if ((event.target as Element | null)?.closest?.('[data-canvas-tool]')) return;
    if (event.key !== 'Escape' || this.selected() === undefined) return;
    event.stopPropagation();
    this.selectItem.emit(undefined);
  }
}
