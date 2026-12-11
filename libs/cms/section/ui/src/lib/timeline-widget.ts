import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';

import { ENV, IMAGE_REF_RESOLVER, resolveImageUrl } from '@okr/shared-config';
import { TimelineConfig } from '@okr/shared-models';
import { ImgDirective } from '@okr/shared-ui';
import { toImgixImageUrl } from '@okr/shared-util-core';

import {
  formatTimelineDate, TIMELINE_DATE_SIZES, timelineColorName, TIMELINE_TITLE_SIZES, TimelineItem, TimelineLinkKind, timelineLinkKind,
  timelineView, TimelineViewSlot
} from '@okr/cms-section-util';

/** imgix crop of a card picture (2× the 180px card for sharp displays). */
const CARD_IMGIX_PARAMS = 'fm=jpg&auto=format,compress,enhance&fit=crop&w=360&h=200';

/** Everything the template needs for one item, computed once per change. */
interface TimelineRow extends TimelineViewSlot {
  item: TimelineItem;
  date: string;
  imageUrl: string;
  linkKind: TimelineLinkKind;
  /** css classes of the <li> */
  cls: string;
}

/**
 * Draws a Zeitstrahl (spec 1.211 §5, §6.6): calendar labels horizontally (row / stagger / angled) or in a column,
 * or hand-written cards above/below a horizontal axis (C) or left/right of a vertical one (D).
 * Used by the reader and by the editor canvas (`editor`): there every item is a focusable button that emits
 * `selectItem`, links are inert, hidden items are dimmed and a click on the empty track clears the selection.
 * The list stays an `<ol>` in date order; the drawn positions come from `timelineView` (pure, in the util lib).
 */
@Component({
  selector: 'okr-timeline-widget',
  standalone: true,
  imports: [NgTemplateOutlet, RouterLink, ImgDirective],
  host: {
    '[style.--date-size]': 'dateSize()',
    '[style.--date-color]': 'dateColor()',
    '[style.--title-size]': 'titleSize()',
    '[style.--title-color]': 'titleColor()',
    '[style.--axis-color]': 'axisColor()',
    '[style.--strip]': "view().ticks.length > 0 ? '30px' : '14px'",
  },
  styles: [`
    :host { display: block; --gap: 16px; --step: calc(var(--date-size) * 1.3 + var(--title-size) * 2.6 + 10px); }
    .empty { padding: 8px 16px; }
    ol { list-style: none; margin: 0px; padding: 0px; }
    li { position: relative; }
    li::before { content: ''; position: absolute; width: 10px; height: 10px; border-radius: 50%; background: var(--date-color); z-index: 1; }

    .date { display: block; font-size: var(--date-size); font-weight: 600; color: var(--date-color); }
    .title { display: block; margin-top: 2px; font-size: var(--title-size); color: var(--title-color); }
    a.entry { display: block; color: inherit; text-decoration: none; }
    a.entry:hover .title { text-decoration: underline; }
    .entry.editor { cursor: pointer; }
    .entry.hidden { opacity: 0.4; }
    .entry.selected { outline: 2px solid var(--ion-color-primary); outline-offset: 2px; border-radius: 4px; }

    /* ---- horizontal: one grid cell per side of the axis, the ol shares the rows via subgrid ---- */
    .scroller { overflow-x: auto; padding-bottom: 8px; }
    .track { display: grid; grid-template-rows: auto var(--strip) auto; grid-template-columns: 100%; min-width: 100%; padding-top: 8px; box-sizing: border-box; }
    .track > ol { grid-row: 1 / span 3; grid-column: 1; display: grid; grid-template-rows: subgrid; grid-template-columns: 100%; }
    .track li { grid-column: 1; justify-self: start; }
    .track li.above { grid-row: 1; align-self: end; margin-bottom: calc(var(--gap) + var(--level) * var(--step)); }
    .track li.above::before { top: calc(100% + var(--gap) + var(--level) * var(--step) - 4px); }
    .track li.below { grid-row: 3; align-self: start; margin-top: var(--gap); }
    .track li.below::before { top: calc(-1 * (var(--gap) + var(--strip)) - 4px); }
    .track li.stem::after { content: ''; position: absolute; left: 50%; width: 1px; background: var(--ion-color-step-300, #c4ccd5); }
    .track li.above.stem::after { top: 100%; height: calc(var(--gap) + var(--level) * var(--step)); }
    .track li.below.stem::after { bottom: 100%; height: calc(var(--gap) + var(--strip)); }
    .strip { grid-row: 2; grid-column: 1; position: relative; border-top: 2px solid var(--axis-color); }
    .tick { position: absolute; top: 8px; transform: translateX(-50%); font-size: 0.7rem; color: var(--ion-color-medium); }
    .tick::before { content: ''; position: absolute; left: 50%; top: -9px; width: 1px; height: 6px; background: var(--axis-color); }

    .snap { scroll-snap-type: x mandatory; }
    .row li { width: 200px; scroll-snap-align: start; }
    .row li::before { left: 0px; }
    .stagger li, .cards li { width: 180px; text-align: center; }
    .stagger li::before, .cards li::before { left: calc(50% - 5px); }
    .stagger .title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .angled li { width: 0px; height: 130px; --gap: 12px; }
    .angled li::before { left: -5px; }
    .angled .entry { position: absolute; left: 0px; bottom: 0px; transform-origin: left bottom; transform: rotate(-40deg); white-space: nowrap; max-width: 200px; overflow: hidden; text-overflow: ellipsis; }
    .angled .date, .angled .title { display: inline; margin: 0px 6px 0px 0px; }

    /* ---- cards ---- */
    .card { background: var(--ion-color-light); border: 1px solid var(--ion-color-step-150, #dde3e9); border-radius: 8px; overflow: hidden; text-align: start; }
    .card img { width: 100%; height: 100px; object-fit: cover; }
    .card .bd { padding: 6px 8px; }
    .card .title { font-weight: 600; }
    .card .subtitle { display: block; font-size: 0.85em; color: var(--ion-color-medium); }
    .card .text { display: block; margin-top: 3px; font-size: 0.85em; white-space: pre-line; }
    .track .card .text { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }

    /* ---- vertical: the legacy column; cards two-column unless narrow ---- */
    .vlist { display: flex; flex-direction: column; gap: 24px; padding: 8px 0px 16px 16px; border-left: 2px solid var(--axis-color); }
    .vlist > li::before { top: 6px; left: -21px; }
    .vtick { position: relative; display: block; width: max-content; margin-bottom: 12px; font-size: 0.7rem; color: var(--ion-color-medium); }
    .vtick::before { content: ''; position: absolute; left: -20px; top: 50%; width: 6px; height: 1px; background: var(--axis-color); }
    .vlist.two-col { position: relative; border-left: 0px; padding-left: 0px; }
    .two-col::before { content: ''; position: absolute; top: 0px; bottom: 0px; left: calc(50% - 1px); width: 2px; background: var(--axis-color); }
    .two-col > li { width: 50%; box-sizing: border-box; }
    .two-col > li.left { padding-right: 28px; }
    .two-col > li.right { margin-left: 50%; padding-left: 28px; }
    .two-col > li.left::before { left: auto; right: -5px; }
    .two-col > li.right::before { left: -5px; }
    .two-col > li .date { position: absolute; top: 2px; white-space: nowrap; }
    .two-col > li.left .date { left: calc(100% + 16px); }
    .two-col > li.right .date { right: calc(100% + 16px); }
    .two-col .vtick { background: var(--ion-card-background, var(--ion-background-color, #fff)); padding: 0px 4px; transform: translateX(-50%); }
    .two-col > li.left .vtick { margin-left: calc(100% + 28px); }
    .two-col > li.right .vtick { margin-left: -28px; }
    .two-col .vtick::before { display: none; }
  `],
  template: `
    @if(rows().length === 0) {
      <div class="empty">{{ emptyText() }}</div>
    } @else if(view().vertical) {
      <ol class="vlist" [class.two-col]="view().cards && !view().singleColumn" [attr.aria-label]="listLabel()" (click)="onTrackClick()">
        @for(row of rows(); track row.item.key) {
          <li [class]="row.cls" [style.margin-top.px]="row.extraGap || null">
            @for(year of row.ticksBefore; track year) {
              <span class="vtick" aria-hidden="true">{{ year }}</span>
            }
            <ng-container [ngTemplateOutlet]="entryTpl" [ngTemplateOutletContext]="{ $implicit: row }" />
          </li>
        }
      </ol>
    } @else {
      <div class="scroller" [class.snap]="!view().cards && view().layout === 'row'" (click)="onTrackClick()">
        <div class="track" [class]="'track ' + (view().cards ? 'cards' : view().layout)" [style.width.px]="view().trackWidth">
          <ol [attr.aria-label]="listLabel()">
            @for(row of rows(); track row.item.key) {
              <li [class]="row.cls" [style.margin-left.px]="row.left" [style.--level]="row.level">
                <ng-container [ngTemplateOutlet]="entryTpl" [ngTemplateOutletContext]="{ $implicit: row }" />
              </li>
            }
          </ol>
          <div class="strip" aria-hidden="true">
            @for(tick of view().ticks; track tick.year) {
              <span class="tick" [style.left.px]="tick.x">{{ tick.year }}</span>
            }
          </div>
        </div>
      </div>
    }

    <ng-template #entryTpl let-row>
      @if(editor()) {
        <div class="entry editor" role="button" tabindex="0" [class.hidden]="row.item.hidden" [class.selected]="row.item.key === selectedKey()"
          [attr.aria-pressed]="row.item.key === selectedKey()" [attr.aria-label]="row.date + ' ' + row.item.title"
          (click)="onItemClick($event, row.item.key)" (keydown.enter)="onItemClick($event, row.item.key)" (keydown.space)="onItemClick($event, row.item.key)">
          <ng-container [ngTemplateOutlet]="bodyTpl" [ngTemplateOutletContext]="{ $implicit: row }" />
        </div>
      } @else if(row.linkKind === 'route') {
        <a class="entry" [routerLink]="row.item.link"><ng-container [ngTemplateOutlet]="bodyTpl" [ngTemplateOutletContext]="{ $implicit: row }" /></a>
      } @else if(row.linkKind === 'external') {
        <a class="entry" [href]="row.item.link" target="_blank" rel="noopener"><ng-container [ngTemplateOutlet]="bodyTpl" [ngTemplateOutletContext]="{ $implicit: row }" /></a>
      } @else {
        <div class="entry"><ng-container [ngTemplateOutlet]="bodyTpl" [ngTemplateOutletContext]="{ $implicit: row }" /></div>
      }
    </ng-template>

    <ng-template #bodyTpl let-row>
      @if(view().cards) {
        @if(view().vertical && !view().singleColumn) {
          <span class="date">{{ row.date }}</span>
        }
        <div class="card">
          @if(row.imageUrl) {
            <img okrImg [src]="row.imageUrl" [alt]="row.item.imageAlt" width="360" height="200" />
          }
          <div class="bd">
            @if(!view().vertical || view().singleColumn) {
              <span class="date">{{ row.date }}</span>
            }
            @if(row.item.title) { <span class="title">{{ row.item.title }}</span> }
            @if(row.item.subtitle) { <span class="subtitle">{{ row.item.subtitle }}</span> }
            @if(row.item.text) { <span class="text">{{ row.item.text }}</span> }
          </div>
        </div>
      } @else {
        <span class="date">{{ row.date }}</span>
        <span class="title">{{ row.item.title }}</span>
      }
    </ng-template>
  `
})
export class TimelineWidget {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;
  private readonly imageRefResolver = inject(IMAGE_REF_RESOLVER, { optional: true });

  // inputs
  public readonly config = input.required<TimelineConfig>();
  public readonly items = input.required<TimelineItem[]>();
  public readonly editor = input(false);
  public readonly selectedKey = input<string | undefined>();
  public readonly emptyText = input('');
  public readonly listLabel = input('');

  // outputs
  public readonly selectItem = output<string | undefined>();

  // state
  private readonly width = signal(0);

  // derived values
  protected readonly view = computed(() => timelineView(this.config(), this.items().map((i) => i.date), this.width()));
  protected readonly rows = computed<TimelineRow[]>(() => {
    const view = this.view();
    const format = this.config().dateFormat;
    return this.items().map((item, i) => {
      const slot = view.slots[i];
      return {
        ...slot,
        item,
        date: formatTimelineDate(item.date, format),
        imageUrl: item.image ? toImgixImageUrl(resolveImageUrl(this.imageRefResolver, item.image), this.imgixBaseUrl, CARD_IMGIX_PARAMS) : '',
        linkKind: timelineLinkKind(item.link),
        cls: this.rowClass(slot, view.cards, view.vertical, view.layout),
      };
    });
  });
  protected readonly dateSize = computed(() => TIMELINE_DATE_SIZES[this.config().dateStyle.size]);
  protected readonly titleSize = computed(() => TIMELINE_TITLE_SIZES[this.config().titleStyle.size]);
  protected readonly dateColor = computed(() => `var(--ion-color-${timelineColorName(this.config().dateStyle.color)})`);
  protected readonly titleColor = computed(() => `var(--ion-color-${timelineColorName(this.config().titleStyle.color)})`);
  protected readonly axisColor = computed(() => `var(--ion-color-${timelineColorName(this.config().axisColor)})`);

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver((entries) => this.width.set(Math.round(entries[0]?.contentRect.width ?? 0)));
      observer.observe(this.host.nativeElement);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected onItemClick(event: Event, key: string): void {
    event.preventDefault();
    event.stopPropagation();
    this.selectItem.emit(key);
  }

  protected onTrackClick(): void {
    if (this.editor()) this.selectItem.emit(undefined);
  }

  private rowClass(slot: TimelineViewSlot, cards: boolean, vertical: boolean, layout: string): string {
    if (vertical) return cards ? (slot.level === 0 ? 'left' : 'right') : '';
    if (cards) return slot.level === 0 ? 'above stem' : 'below stem';
    return layout === 'stagger' ? 'above stem' : 'above';
  }
}
