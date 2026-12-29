import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { IonButton, IonIcon } from '@ionic/angular';

import { WhiteboardItem, WhiteboardItemKind } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { DrawingUiI18n, DrawingViewer } from '@okr/instruments-vectordraw-ui';
import {
  BoardPoint, BoardSize, clampItemSize, clampToCanvas, DEFAULT_NOTE_COLOR, getItemLink, isAutoSized, itemFootprint, stretchTemplate, toTurnedPoint, WhiteboardDrawingView, WhiteboardI18n, WhiteboardTemplate, WhiteboardZone,
} from '@okr/instruments-whiteboard-util';

/** A single item's new position after a drag (spec: written on pointerup, last-write-wins). */
export interface WhiteboardItemMove {
  key: string;
  x: number;
  y: number;
}

/** A single item's new size after dragging its resize handle (written on pointerup, like a move). */
export interface WhiteboardItemResize {
  key: string;
  w: number;
  h: number;
}

/** A request to add a new item at a canvas position (the store builds the model). */
export interface WhiteboardItemAdd {
  kind: WhiteboardItemKind;
  x: number;
  y: number;
}

interface DragState { key: string; mode: 'move' | 'resize'; start: BoardPoint; item: WhiteboardItem; w: number; h: number; moved: boolean; }
interface PanState { start: BoardPoint; origPanX: number; origPanY: number; }

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 3;
const DRAG_THRESHOLD = 3; // px of pointer travel before a press counts as a drag (vs a tap)
const DOUBLE_TAP_MS = 350; // two taps on the same item within this time = double-tap (dblclick is unreliable on touch)
const NO_VIEW: WhiteboardDrawingView = { state: 'loading', svgUrl: '', canEdit: false };

/**
 * The free-canvas whiteboard renderer — a **dumb** component (spec's hand-rolled DOM + CSS-transform
 * approach, deliberately no canvas library). A `transform: translate(pan) scale(zoom)` on a viewport
 * wrapper holds absolutely-positioned note/label/drawing/icon `div`s (a drawing shows its SVG through the Fabric-free
 * `DrawingViewer`, an `<img>`); native pointer events drive drag & pan.
 * This buys native text rendering, a11y, CSS theming and `@for` rendering from a signal store for free.
 *
 * The fields of a template are stretched to the window (`stretchTemplate`), and `rotated` turns the whole board by 90°.
 * Items come in and go out with their stored position in template units; everything in between works with the shown one.
 *
 * It owns only view state (pan / zoom / in-flight drag). During a drag ONLY local state changes; on
 * `pointerup` it emits one `itemMoved` (or `itemResized` for the corner handle) — the parent writes it and the live stream feeds it back
 * (spec: "während des Drags nur lokalen State, erst auf pointerup schreiben"). It never touches
 * Firestore or a store; it emits intents (`itemMoved` / `itemResized` / `itemSelected` / `itemAdded`).
 */
@Component({
  selector: 'okr-whiteboard-canvas',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SvgIconPipe, DrawingViewer, IonButton, IonIcon],
  styles: [`
    :host { display: block; width: 100%; height: 100%; }
    .surface {
      position: relative; width: 100%; height: 100%; overflow: hidden;
      background: var(--ion-color-step-50, #f7f7f7); touch-action: none; cursor: grab; user-select: none; -webkit-user-select: none;
    }
    .surface.panning { cursor: grabbing; }
    .stage { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
    .viewport { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
    .bg { position: absolute; top: 0; left: 0; width: 100%; height: 100%; object-fit: contain; pointer-events: none; user-select: none; }
    .zone { position: absolute; box-sizing: border-box; border: 1px dashed var(--ion-color-step-300, #c4c4c4); }
    .zone-label { position: absolute; top: 6px; left: 8px; font-size: 13px; font-weight: 600; color: var(--ion-color-medium); text-transform: uppercase; letter-spacing: .04em; }
    .zone-symbol { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 120px; opacity: .3; pointer-events: none; user-select: none; }
    .caption { position: absolute; display: flex; align-items: center; justify-content: center; gap: 8px; font-size: 14px; color: var(--ion-color-medium); white-space: nowrap; user-select: none; }
    .caption.axis { font-size: 16px; font-weight: 600; color: var(--ion-text-color); }
    .caption.vertical { writing-mode: vertical-rl; transform: rotate(180deg); }
    .item {
      position: absolute; box-sizing: border-box; padding: 8px; overflow: hidden;
      font-size: 14px; line-height: 1.25; white-space: pre-wrap; word-break: break-word; cursor: pointer;
    }
    /* no size of its own: as small as its name allows, long names wrap; room for the resize handle on the right */
    .item.auto { width: max-content; min-width: 60px; max-width: 240px; min-height: 32px; padding-right: 20px; }
    .item.note { border-radius: 4px; background: var(--note); box-shadow: 0 2px 4px rgba(0,0,0,.18); }
    .item.label { background: transparent; color: var(--note, var(--ion-text-color)); font-weight: 600; }
    /* the link sits above the resize handle: room for both */
    .item.linked { min-width: 72px; min-height: 48px; padding-right: 32px; }
    .item-link { position: absolute; top: 0; right: 0; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; color: inherit; }
    .item-link ion-icon { font-size: 16px; }
    .item.selected { outline: 2px solid var(--ion-color-primary); outline-offset: 1px; }
    .item.dragging { opacity: .85; box-shadow: 0 6px 14px rgba(0,0,0,.28); }
    .item.drawing.read-only { cursor: default; }
    .item.drawing { padding: 0; background: var(--ion-background-color, #fff); border: 1px solid var(--ion-color-step-200, #ccc); white-space: normal; }
    .item.drawing okr-drawing-viewer { width: 100%; height: 100%; pointer-events: none; user-select: none; }
    .drawing-note { padding: 8px; color: var(--ion-color-medium); font-style: italic; }
    .item.icon { padding: 0; overflow: visible; color: var(--note, var(--ion-text-color)); }
    .item.icon.linked { min-width: 0; min-height: 0; padding: 0; }
    .item.icon > ion-icon { display: block; width: 100%; height: 100%; pointer-events: none; }
    /* an icon can be small: its link sits outside the corner, not on the picture */
    .item.icon > .item-link { top: -14px; right: -14px; color: var(--ion-text-color); }
    .item-actions { position: absolute; top: 4px; right: 4px; display: flex; gap: 4px; }
    .item-actions button { display: inline-flex; align-items: center; justify-content: center; min-width: 36px; min-height: 36px; border: 0;
      border-radius: 18px; cursor: pointer; background: var(--ion-color-primary); color: var(--ion-color-primary-contrast); box-shadow: 0 1px 4px rgba(0,0,0,.25); }
    .item-actions ion-icon { font-size: 18px; }
    .resize-handle { position: absolute; right: 0; bottom: 0; width: 24px; height: 24px; cursor: nwse-resize; touch-action: none; opacity: .45; }
    .resize-handle::after { content: ''; position: absolute; right: 4px; bottom: 4px; width: 9px; height: 9px;
      border-right: 2px solid var(--ion-color-dark, #222); border-bottom: 2px solid var(--ion-color-dark, #222); }
    .item:hover > .resize-handle, .item.selected > .resize-handle, .item.dragging > .resize-handle { opacity: 1; }
    .placeholder { color: var(--ion-color-medium); font-style: italic; }
    .controls { position: absolute; right: 12px; bottom: 12px; display: flex; flex-direction: column; gap: 6px; }
    .controls ion-button { --padding-start: 6px; --padding-end: 6px; margin: 0; }
    .add-controls { position: absolute; left: 12px; bottom: 12px; display: flex; gap: 6px; }
    .empty-hint { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--ion-color-medium); pointer-events: none; }
  `],
  template: `
    <div class="surface" [class.panning]="!!pan.dragging"
         #surface
         (pointerdown)="onSurfacePointerDown($event)"
         (pointermove)="onPointerMove($event)"
         (pointerup)="onPointerUp($event)"
         (pointercancel)="onPointerUp($event)"
         (wheel)="onWheel($event)">
     <div class="stage" [style.width.px]="stageSize().w" [style.height.px]="stageSize().h" [style.transform]="stageTransform()">

      <div class="viewport" [style.transform]="transform()"
           [style.width.px]="shown().template.width" [style.height.px]="shown().template.height">

        @if (template().backgroundUrl) {
          <img class="bg" [src]="template().backgroundUrl" alt="" draggable="false" />
        }

        @for (zone of shown().template.zones; track zone.id) {
          <div class="zone"
               [style.left.px]="zone.x" [style.top.px]="zone.y"
               [style.width.px]="zone.w" [style.height.px]="zone.h"
               [style.background]="zone.color ? 'color-mix(in srgb, ' + zone.color + ' 8%, transparent)' : 'transparent'">
            <span class="zone-label">{{ zoneLabel(zone) }}</span>
            @if (zone.symbol) { <span class="zone-symbol" aria-hidden="true">{{ zone.symbol }}</span> }
          </div>
        }

        @for (caption of shown().template.captions ?? []; track caption.id) {
          <div class="caption" [class.axis]="caption.isAxis" [class.vertical]="caption.isVertical"
               [style.left.px]="caption.x" [style.top.px]="caption.y"
               [style.width.px]="caption.w" [style.height.px]="caption.h">
            @if (caption.arrow === 'start') { <span aria-hidden="true">←</span> }
            <span>{{ templateTexts()[caption.id] }}</span>
            @if (caption.arrow === 'end') { <span aria-hidden="true">→</span> }
          </div>
        }

        @for (item of renderItems(); track item.key) {
          <div class="item"
               [class.note]="item.kind === 'sticker'"
               [class.label]="item.kind === 'label'"
               [class.auto]="autoSized(item)"
               [class.drawing]="item.kind === 'drawing'"
               [class.icon]="item.kind === 'icon'"
               [class.linked]="!!itemLink(item)"
               [class.selected]="item.key === selectedKey()"
               [class.dragging]="item.key === drag.dragging?.key"
               [class.read-only]="readOnly()"
               [style.left.px]="item.x" [style.top.px]="item.y" [style.translate]="keepInside(item)"
               [style.width.px]="autoSized(item) ? null : item.w" [style.height.px]="autoSized(item) ? null : item.h"
               [style.--note]="item.color || defaultTint(item.kind)"
               [title]="item.kind === 'icon' ? item.text : ''"
               (pointerdown)="onItemPointerDown($event, item)"
               (click)="onItemClick($event, item)">
            @if (item.kind === 'drawing') {
              @let view = drawingView(item);
              @switch (view.state) {
                @case ('ready') { <okr-drawing-viewer [svgUrl]="view.svgUrl" [documentKey]="view.documentKey" [svgPath]="view.svgPath" [canEdit]="false" [i18n]="drawingI18n()" /> }
                <!-- also for a drawing the user may not see: the same note, so its name never shows -->
                @case ('missing') { <div class="drawing-note">{{ i18n().drawingMissing() }}</div> }
                @case ('empty') { <div class="drawing-note">{{ i18n().drawingEmpty() }}</div> }
              }
              @if (item.key === selectedKey()) {
                <div class="item-actions">
                  @if (view.canEdit) {
                    <button type="button" [title]="i18n().openDrawing()" [attr.aria-label]="i18n().openDrawing()"
                      (pointerdown)="$event.stopPropagation()" (click)="onOpenDrawing($event, item)">
                      <ion-icon src="{{ 'edit' | svgIcon }}" aria-hidden="true" />
                    </button>
                  }
                  @if (!readOnly()) {
                    <button type="button" [title]="i18n().itemOptions()" [attr.aria-label]="i18n().itemOptions()"
                      (pointerdown)="$event.stopPropagation()" (click)="onItemOptions($event, item)">
                      <ion-icon src="{{ 'ellipsis-vertical' | svgIcon }}" aria-hidden="true" />
                    </button>
                  }
                </div>
              }
            } @else {
              @if (item.kind === 'icon') {
                <ion-icon src="{{ item.icon ?? '' | svgIcon }}" aria-hidden="true" />
              } @else if (item.text) { {{ item.text }} } @else { <span class="placeholder">…</span> }
              @if (itemLink(item); as link) {
                <!-- stops the press: it must neither drag the note nor pan; the click must not open the dialog -->
                <a class="item-link" [href]="link" target="_blank" rel="noopener noreferrer" [title]="i18n().itemUrl_open()" [attr.aria-label]="i18n().itemUrl_open()"
                  (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()">
                  <ion-icon src="{{ 'link' | svgIcon }}" aria-hidden="true" />
                </a>
              }
            }
            @if (!readOnly()) {
              <div class="resize-handle" aria-hidden="true"
                   (pointerdown)="onResizePointerDown($event, item)"></div>
            }
          </div>
        }
      </div>

      @if (items().length === 0 && template().zones.length === 0) {
        <div class="empty-hint">{{ i18n().emptyCanvas() }}</div>
      }

      <!-- the button bars stop the press: the surface would capture the pointer to pan and swallow their click -->
      @if (!readOnly()) {
        <div class="add-controls" (pointerdown)="$event.stopPropagation()">
          <ion-button size="small" fill="solid" (click)="addItem('sticker')" [title]="i18n().addNote()">
            <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
          </ion-button>
        </div>
      }

      <div class="controls" (pointerdown)="$event.stopPropagation()">
        <ion-button size="small" fill="solid" color="light" (click)="zoomByStep(1.2)" [title]="i18n().zoomIn()">
          <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
        </ion-button>
        <ion-button size="small" fill="solid" color="light" (click)="zoomByStep(1/1.2)" [title]="i18n().zoomOut()">
          <ion-icon slot="icon-only" src="{{ 'remove' | svgIcon }}" />
        </ion-button>
        <ion-button size="small" fill="solid" color="light" (click)="resetView()" [title]="i18n().zoomReset()">
          <ion-icon slot="icon-only" src="{{ 'scan' | svgIcon }}" />
        </ion-button>
      </div>
     </div>
    </div>
  `,
})
export class WhiteboardCanvas {
  public readonly items = input.required<WhiteboardItem[]>();
  public readonly template = input.required<WhiteboardTemplate>();
  public readonly i18n = input.required<WhiteboardI18n>();
  /** The template's resolved texts, by the ids of `getTemplateTextKeys` (store-driven i18n); a missing zone name falls back to labelKey. */
  public readonly templateTexts = input<Record<string, string>>({});
  public readonly readOnly = input(false);
  /** the board is turned by 90° clockwise, for a phone or tablet held sideways */
  public readonly rotated = input(false);
  /** what each drawing item shows, by drawingKey (the parent derives it: `whiteboardDrawingView`) */
  public readonly drawingViews = input<Record<string, WhiteboardDrawingView>>({});
  public readonly drawingI18n = input.required<DrawingUiI18n>();

  public readonly itemMoved = output<WhiteboardItemMove>();
  public readonly itemResized = output<WhiteboardItemResize>();
  public readonly itemSelected = output<WhiteboardItem>();
  public readonly itemAdded = output<WhiteboardItemAdd>();
  /** double-tap (or the edit button) on a drawing item the user may edit: the parent opens the drawing editor */
  public readonly drawingOpened = output<WhiteboardItem>();

  private readonly surface = viewChild.required<ElementRef<HTMLElement>>('surface');

  /** the window, in screen pixels; 0 until it is measured */
  private readonly surfaceSize = signal<BoardSize>({ w: 0, h: 0 });
  /** the same seen from the board: width and height swap when it is turned */
  protected readonly stageSize = computed<BoardSize>(() => {
    const { w, h } = this.surfaceSize();
    return this.rotated() ? { w: h, h: w } : { w, h };
  });
  protected readonly stageTransform = computed(() => this.rotated() ? `translateX(${this.surfaceSize().w}px) rotate(90deg)` : 'none');
  /** the template with its fields stretched to the window */
  protected readonly shown = computed(() => stretchTemplate(this.template(), this.stageSize()));

  protected readonly selectedKey = signal<string>('');

  // view state
  private readonly zoom = signal(1);
  private readonly panX = signal(0);
  private readonly panY = signal(0);
  protected readonly transform = computed(() => `translate(${this.panX()}px, ${this.panY()}px) scale(${this.zoom()})`);

  // in-flight drag / pan (plain fields; only dragOverlay drives re-render during a drag)
  protected drag: { dragging: DragState | null } = { dragging: null };
  protected pan: { dragging: PanState | null } = { dragging: null };
  private readonly dragOverlay = signal<WhiteboardItem | null>(null);

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        // a page in the background measures 0: keep the last size
        if (width > 0 && height > 0) this.surfaceSize.set({ w: width, h: height });
      });
      observer.observe(this.surface().nativeElement);
      destroyRef.onDestroy(() => observer.disconnect());
    });
    effect(() => {
      this.rotated();
      untracked(() => this.resetView());
    });
  }

  /** Items at their shown position, with the in-flight position / size overlaid on the dragged item. */
  protected readonly renderItems = computed<WhiteboardItem[]>(() => {
    const { toShown } = this.shown();
    const overlay = this.dragOverlay();
    const items = this.items().map(item => ({ ...item, ...toShown(item) }));
    if (!overlay) return items;
    return items.map(item => item.key === overlay.key
      ? { ...item, x: overlay.x, y: overlay.y, w: overlay.w, h: overlay.h } : item);
  });

  protected zoneLabel(zone: WhiteboardZone): string {
    return this.templateTexts()[zone.id] ?? zone.labelKey;
  }

  /** An item does not shrink with the fields: near the right or bottom edge it moves back onto the board (percent = its own size). */
  protected keepInside(item: WhiteboardItem): string {
    const { width, height } = this.shown().template;
    return `min(0px, calc(${width - item.x}px - 100%)) min(0px, calc(${height - item.y}px - 100%))`;
  }

  /** The item as it is stored; `renderItems` carry the shown position, which must never be saved. */
  private storedItem(item: WhiteboardItem): WhiteboardItem {
    return this.items().find(it => it.key === item.key) ?? { ...item, ...this.shown().toStored(item) };
  }

  /** Where the pointer is, seen from the board (before pan and zoom). */
  private stagePoint(event: MouseEvent): BoardPoint {
    const rect = this.surface().nativeElement.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    return this.rotated() ? toTurnedPoint(point, rect.width) : point;
  }

  protected drawingView(item: WhiteboardItem): WhiteboardDrawingView {
    return this.drawingViews()[item.drawingKey ?? ''] ?? NO_VIEW;
  }

  protected itemLink(item: WhiteboardItem): string {
    return getItemLink(item);
  }

  protected autoSized(item: WhiteboardItem): boolean {
    return isAutoSized(item);
  }

  protected defaultTint(kind: WhiteboardItemKind): string {
    return kind === 'sticker' ? DEFAULT_NOTE_COLOR : 'var(--ion-text-color)';
  }

  /*-------------------------- item drag --------------------------------*/

  protected onItemPointerDown(event: PointerEvent, item: WhiteboardItem): void {
    this.startDrag(event, item, 'move');
  }

  protected onResizePointerDown(event: PointerEvent, item: WhiteboardItem): void {
    this.startDrag(event, item, 'resize');
  }

  private startDrag(event: PointerEvent, item: WhiteboardItem, mode: DragState['mode']): void {
    if (this.readOnly()) return;
    this.suppressNextClick = false; // a new press: an earlier drag whose click never came is over
    event.stopPropagation(); // don't also start a surface pan
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    // the size on the board: an item sized to its content has none of its own
    const element = (event.target as HTMLElement).closest<HTMLElement>('.item');
    const w = isAutoSized(item) && element ? element.offsetWidth : item.w;
    const h = isAutoSized(item) && element ? element.offsetHeight : item.h;
    // start where the item is seen, see keepInside
    const { width, height } = this.shown().template;
    const seen = { ...item, x: Math.min(item.x, width - w), y: Math.min(item.y, height - h) };
    this.drag.dragging = { key: item.key, mode, start: this.stagePoint(event), item: seen, w, h, moved: false };
  }

  protected onItemClick(event: MouseEvent, item: WhiteboardItem): void {
    // A click that concluded a real drag must not also open the editor.
    if (this.suppressNextClick) { this.suppressNextClick = false; return; }
    this.selectedKey.set(item.key);
    if (item.kind === 'drawing') {
      // a tap selects (its buttons appear), a double-tap opens the drawing editor; the item modal is behind «…»
      const now = Date.now();
      const isDoubleTap = this.lastTap.key === item.key && now - this.lastTap.at <= DOUBLE_TAP_MS;
      this.lastTap = isDoubleTap ? { key: '', at: 0 } : { key: item.key, at: now };
      if (isDoubleTap && this.drawingView(item).canEdit) this.drawingOpened.emit(this.storedItem(item));
      return;
    }
    this.itemSelected.emit(this.storedItem(item)); // also read-only: description and link only show in the dialog
  }

  protected onOpenDrawing(event: MouseEvent, item: WhiteboardItem): void {
    event.stopPropagation();
    if (this.drawingView(item).canEdit) this.drawingOpened.emit(this.storedItem(item));
  }

  protected onItemOptions(event: MouseEvent, item: WhiteboardItem): void {
    event.stopPropagation();
    if (!this.readOnly()) this.itemSelected.emit(this.storedItem(item));
  }

  private suppressNextClick = false;
  private lastTap = { key: '', at: 0 };

  /*-------------------------- surface pan --------------------------------*/

  protected onSurfacePointerDown(event: PointerEvent): void {
    this.pan.dragging = { start: this.stagePoint(event), origPanX: this.panX(), origPanY: this.panY() };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  protected onPointerMove(event: PointerEvent): void {
    const d = this.drag.dragging;
    if (d) {
      const point = this.stagePoint(event);
      const dx = (point.x - d.start.x) / this.zoom();
      const dy = (point.y - d.start.y) / this.zoom();
      if (!d.moved && Math.hypot(point.x - d.start.x, point.y - d.start.y) > DRAG_THRESHOLD) d.moved = true;
      if (d.moved) {
        this.dragOverlay.set(d.mode === 'resize'
          ? { ...d.item, ...clampItemSize(this.shown().template, d.item, d.w + dx, d.h + dy) }
          : { ...d.item, x: d.item.x + dx, y: d.item.y + dy });
      }
      return;
    }
    const p = this.pan.dragging;
    if (p) {
      const point = this.stagePoint(event);
      this.panX.set(p.origPanX + (point.x - p.start.x));
      this.panY.set(p.origPanY + (point.y - p.start.y));
    }
  }

  protected onPointerUp(_event: PointerEvent): void {
    const d = this.drag.dragging;
    if (d) {
      const overlay = this.dragOverlay();
      if (d.moved && overlay) {
        if (d.mode === 'resize') {
          this.itemResized.emit({ key: d.key, w: overlay.w, h: overlay.h });
        } else {
          const { template, toStored } = this.shown();
          this.itemMoved.emit({ key: d.key, ...toStored(clampToCanvas(template, { ...overlay, w: d.w, h: d.h })) });
        }
        this.suppressNextClick = true; // the trailing click is the end of a drag, not a tap
      }
      this.drag.dragging = null;
      this.dragOverlay.set(null);
    }
    this.pan.dragging = null;
  }

  /*-------------------------- zoom --------------------------------*/

  protected onWheel(event: WheelEvent): void {
    event.preventDefault();
    const point = this.stagePoint(event);
    this.zoomAround(event.deltaY < 0 ? 1.1 : 1 / 1.1, point.x, point.y);
  }

  protected zoomByStep(factor: number): void {
    const { w, h } = this.stageSize();
    this.zoomAround(factor, w / 2, h / 2);
  }

  /** Zoom by `factor` keeping the stage point (sx, sy) visually fixed. */
  private zoomAround(factor: number, sx: number, sy: number): void {
    const oldZoom = this.zoom();
    const newZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, oldZoom * factor));
    if (newZoom === oldZoom) return;
    // keep the canvas point under (sx,sy) fixed: pan' = s - (s - pan) * (new/old)
    const ratio = newZoom / oldZoom;
    this.panX.set(sx - (sx - this.panX()) * ratio);
    this.panY.set(sy - (sy - this.panY()) * ratio);
    this.zoom.set(newZoom);
  }

  /** Back to the initial view: the fields fill the window (the blank wall: original size, top left corner). */
  protected resetView(): void {
    this.zoom.set(1);
    this.panX.set(0);
    this.panY.set(0);
  }

  /*-------------------------- add --------------------------------*/

  /** Asks for a new item in the middle of the visible area. Also called by the page's context menu (text, drawing, icon). */
  public addItem(kind: WhiteboardItemKind): void {
    const stage = this.stageSize();
    const { template, toStored } = this.shown();
    // canvas coords of the window's centre, offset so the new item is centred there
    const cx = (stage.w / 2 - this.panX()) / this.zoom();
    const cy = (stage.h / 2 - this.panY()) / this.zoom();
    const { w, h } = itemFootprint(kind);
    const spot = toStored(clampToCanvas(template, { x: cx - w / 2, y: cy - h / 2, w, h } as WhiteboardItem));
    this.itemAdded.emit({ kind, x: spot.x, y: spot.y });
  }
}
