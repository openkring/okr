import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, TemplateRef, untracked } from '@angular/core';
import { IonButton, IonIcon } from '@ionic/angular';

import { PresentationItem, PresentationModel, PresentationStop } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';

import { Camera, cameraForRect, cameraTransform, itemsBounds, MAX_ZOOM, MIN_ZOOM, PresentationI18n, Rect, stopRect } from '@okr/instruments-presentation-util';

import { PresentationItemView } from './presentation-item-view';

/** An item's new top-left after a drag (written on pointerup only). */
export interface PresentationItemMove { key: string; x: number; y: number; }
/** An item's new size after a resize (written on pointerup only). */
export interface PresentationItemResize { key: string; w: number; h: number; }
/** A stop dragged onto another stop's marker: move the stop at `from` to `to`. */
export interface PresentationStopMove { from: number; to: number; }

type Point = { x: number; y: number };

interface ItemDrag { key: string; startX: number; startY: number; origX: number; origY: number; moved: boolean; }
interface ItemResize { key: string; startX: number; startY: number; origW: number; origH: number; rotation: number; moved: boolean; }
interface StopDrag { index: number; startX: number; startY: number; moved: boolean; }
interface Pan { startX: number; startY: number; orig: Camera; }

const DRAG_THRESHOLD = 3;   // px of pointer travel before a press counts as a drag (vs a tap)
const MIN_ITEM_SIZE = 40;   // smallest item the resize handle allows (canvas units)
const ZOOM_STEP = 1.2;
const WHEEL_STEP = 1.1;
/** Elements whose pointer events belong to themselves (video controls, document links), never to a pan. */
const INTERACTIVE = 'video, audio, a, button, input, textarea, select, ion-button';

/**
 * The Präsentation canvas — a **dumb** renderer of items on a free, zoomable plane with the path of
 * stops on top. Same approach as the whiteboard canvas: plain DOM + one CSS transform on a content
 * element (`transform-origin: 0 0`), native pointer events with pointer capture.
 *
 * - **Camera.** With `camera` set the view is controlled (player, print) and pointer pan/zoom is off.
 *   Without it the canvas keeps its own camera: drag the background to pan, wheel or the buttons to
 *   zoom; it first fits all items. The camera is only applied once the host has a measured size.
 * - **Edit mode** (`mode = 'edit'`, the feature only allows it on wide screens): drag items, resize the
 *   selected one by its corner handle (min 40×40), drag a stop marker onto another to reorder. Only local
 *   state changes during a drag; one output is emitted on pointerup.
 * - It never touches a store; it emits intents.
 */
@Component({
  selector: 'okr-presentation-canvas',
  standalone: true,
  imports: [PresentationItemView, SvgIconPipe, IonButton, IonIcon],
  styles: [`
    :host { display: block; position: relative; width: 100%; height: 100%; overflow: hidden; }
    .surface { position: absolute; inset: 0; overflow: hidden; touch-action: none; user-select: none;
               background: var(--canvas-bg, var(--ion-color-step-50, #f7f7f7)); }
    .surface.free { cursor: grab; }
    .surface.panning { cursor: grabbing; }
    .content { position: absolute; top: 0; left: 0; width: 0; height: 0; transform-origin: 0 0; }
    .content.unmeasured { visibility: hidden; }
    .item { position: absolute; box-sizing: border-box; transform-origin: 50% 50%; }
    .editing .item { cursor: move; }
    .editing .item-body { pointer-events: none; }
    .item.selected { outline: calc(2px * var(--inv-zoom, 1)) solid var(--ion-color-primary); }
    .item.dragging { opacity: .85; }
    .handle { position: absolute; right: 0; bottom: 0; width: calc(16px * var(--inv-zoom, 1)); height: calc(16px * var(--inv-zoom, 1));
              transform: translate(50%, 50%); background: var(--ion-color-primary); border-radius: 2px; cursor: nwse-resize; }
    .viewport-stop { position: absolute; box-sizing: border-box; pointer-events: none; transform-origin: 50% 50%;
                     border: calc(2px * var(--inv-zoom, 1)) dashed var(--ion-color-tertiary, #5260ff); }
    .path { position: absolute; left: 0; top: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
    .path polyline { fill: none; stroke: var(--ion-color-tertiary, #5260ff); stroke-width: 3; stroke-dasharray: 8 6; opacity: .7; }
    .anchor { position: absolute; width: 0; height: 0; }
    .marker { position: absolute; left: 0; top: 0; width: 32px; height: 32px; border-radius: 50%;
              display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 15px;
              background: var(--ion-color-tertiary, #5260ff); color: var(--ion-color-tertiary-contrast, #fff);
              box-shadow: 0 2px 6px rgba(0,0,0,.3); cursor: pointer; }
    .editing .marker { cursor: grab; }
    .marker.drop-target { outline: 3px solid var(--ion-color-warning, #ffc409); }
    .marker.dragging { opacity: .7; cursor: grabbing; }
    .controls { position: absolute; right: 12px; bottom: 12px; display: flex; flex-direction: column; gap: 6px; }
    .controls ion-button { --padding-start: 6px; --padding-end: 6px; margin: 0; }
    .empty-hint { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
                  padding: 16px; text-align: center; color: var(--ion-color-medium); pointer-events: none; }
  `],
  template: `
    <div class="surface"
         [class.free]="!isControlled()"
         [class.panning]="panning()"
         [style.--canvas-bg]="background() || null"
         (pointerdown)="onSurfacePointerDown($event)"
         (pointermove)="onPointerMove($event)"
         (pointerup)="onPointerUp($event)"
         (pointercancel)="onPointerCancel()"
         (wheel)="onWheel($event)">

      <div class="content"
           [class.unmeasured]="!transform()"
           [class.editing]="isEditing()"
           [style.transform]="transform()"
           [style.--inv-zoom]="invZoom()">

        @for (item of renderItems(); track item.key) {
          <div class="item"
               [class.selected]="item.key === selectedKey()"
               [class.dragging]="item.key === draggingKey()"
               [style.left.px]="item.x" [style.top.px]="item.y"
               [style.width.px]="item.w" [style.height.px]="item.h"
               [style.z-index]="item.z"
               [style.transform]="'rotate(' + (item.rotation || 0) + 'deg)'"
               (pointerdown)="onItemPointerDown($event, item)"
               (click)="onItemClick(item)">
            <okr-presentation-item-view class="item-body" [item]="item" [i18n]="i18n()"
              [active]="item.key === activeKey()" [itemTemplate]="itemTemplate()" />
            @if (isEditing() && item.key === selectedKey()) {
              <div class="handle" (pointerdown)="onHandlePointerDown($event, item)"></div>
            }
          </div>
        }

        @if (showPath()) {
          @for (vs of viewportStops(); track vs.key) {
            <div class="viewport-stop"
                 [style.z-index]="topZ()"
                 [style.left.px]="vs.rect.x" [style.top.px]="vs.rect.y"
                 [style.width.px]="vs.rect.w" [style.height.px]="vs.rect.h"
                 [style.transform]="'rotate(' + vs.rect.rotation + 'deg)'"></div>
          }
          <svg class="path" [style.z-index]="topZ()">
            <polyline [attr.points]="pathPoints()" vector-effect="non-scaling-stroke" />
          </svg>
          @for (m of markers(); track m.key) {
            <div class="anchor" [style.left.px]="m.x" [style.top.px]="m.y" [style.z-index]="topZ() + 1">
              <div class="marker"
                   [attr.data-stop-index]="m.index"
                   [class.drop-target]="m.index === dropTarget()"
                   [class.dragging]="m.index === draggingStop()"
                   [style.transform]="markerTransform()"
                   (pointerdown)="onMarkerPointerDown($event, m.index)"
                   (click)="onMarkerClick(m.index)">{{ m.index + 1 }}</div>
            </div>
          }
        }
      </div>

      @if (isEditing() && items().length === 0) {
        <div class="empty-hint">{{ i18n().emptyCanvas() }}</div>
      }

      @if (!isControlled()) {
        <div class="controls">
          <ion-button size="small" fill="solid" color="light" (click)="zoomIn()" [title]="i18n().zoomIn()">
            <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
          </ion-button>
          <ion-button size="small" fill="solid" color="light" (click)="zoomOut()" [title]="i18n().zoomOut()">
            <ion-icon slot="icon-only" src="{{ 'remove' | svgIcon }}" />
          </ion-button>
          <ion-button size="small" fill="solid" color="light" (click)="resetView()" [title]="i18n().zoomReset()">
            <ion-icon slot="icon-only" src="{{ 'scan' | svgIcon }}" />
          </ion-button>
        </div>
      }
    </div>
  `,
})
export class PresentationCanvas {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  /*-------------------------- inputs / outputs --------------------------------*/

  public readonly items = input.required<PresentationItem[]>();
  /** The path; drawn as numbered markers and a connecting line when `showPath` is on. */
  public readonly stops = input<PresentationStop[]>([]);
  /** Set = controlled camera (player, print), pointer pan/zoom off. Unset = free pan/zoom. */
  public readonly camera = input<Camera | undefined>();
  public readonly mode = input<'edit' | 'view'>('view');
  public readonly showPath = input(false);
  /** Canvas colour; '' = theme default. */
  public readonly background = input('');
  public readonly selectedKey = input('');
  /** The item the camera rests on: a video item plays while active (player). */
  public readonly activeKey = input('');
  /** Renders `section` items (the feature lib draws the CMS section). */
  public readonly itemTemplate = input<TemplateRef<{ $implicit: PresentationItem }> | undefined>();
  public readonly i18n = input.required<PresentationI18n>();

  public readonly itemMoved = output<PresentationItemMove>();
  public readonly itemResized = output<PresentationItemResize>();
  public readonly itemSelected = output<PresentationItem>();
  public readonly stopSelected = output<PresentationStop>();
  public readonly stopMoved = output<PresentationStopMove>();
  /** The canvas rect currently visible (for «add viewport stop»). */
  public readonly viewportChanged = output<Rect>();

  /*-------------------------- view state --------------------------------*/

  /** The host's measured size; 0×0 until the first layout. */
  private readonly size = signal({ w: 0, h: 0 });
  private readonly measured = computed(() => this.size().w > 0 && this.size().h > 0);
  /** The camera of the free (uncontrolled) view. */
  private readonly freeCamera = signal<Camera | undefined>(undefined);
  /** Whether the free camera has been fitted to real items yet (they may arrive after the first layout). */
  private fittedToItems = false;

  protected readonly isControlled = computed(() => !!this.camera());
  protected readonly isEditing = computed(() => this.mode() === 'edit');
  private readonly effectiveCamera = computed(() => this.camera() ?? this.freeCamera());

  protected readonly transform = computed(() => {
    const cam = this.effectiveCamera();
    const { w, h } = this.size();
    return cam && this.measured() ? cameraTransform(cam, w, h) : '';
  });
  protected readonly invZoom = computed(() => 1 / (this.effectiveCamera()?.zoom ?? 1));
  protected readonly markerTransform = computed(() =>
    `translate(-50%, -50%) rotate(${this.effectiveCamera()?.rotation ?? 0}deg) scale(${this.invZoom()})`);

  // in-flight gestures: plain fields; only the signals below drive re-rendering
  private itemDrag: ItemDrag | null = null;
  private itemResize: ItemResize | null = null;
  private stopDrag: StopDrag | null = null;
  private pan: Pan | null = null;
  private suppressNextClick = false;

  private readonly dragPos = signal<{ key: string; x: number; y: number } | null>(null);
  private readonly dragSize = signal<{ key: string; w: number; h: number } | null>(null);
  protected readonly draggingKey = computed(() => this.dragPos()?.key ?? this.dragSize()?.key ?? '');
  protected readonly panning = signal(false);
  protected readonly draggingStop = signal(-1);
  protected readonly dropTarget = signal(-1);

  /** Items with the in-flight drag position / size laid over the item being changed. */
  protected readonly renderItems = computed<PresentationItem[]>(() => {
    const pos = this.dragPos();
    const size = this.dragSize();
    if (!pos && !size) return this.items();
    return this.items().map(item => {
      if (pos?.key === item.key) return { ...item, x: pos.x, y: pos.y };
      if (size?.key === item.key) return { ...item, w: size.w, h: size.h };
      return item;
    });
  });

  /*-------------------------- path --------------------------------*/

  /** The stop rects, computed by the util's `stopRect` against the current items. */
  private readonly stopRects = computed(() => {
    const p = Object.assign(new PresentationModel(''), { items: this.items() });
    return this.stops().map(stop => ({ stop, rect: stopRect(stop, p) }));
  });

  protected readonly markers = computed(() =>
    this.stopRects().map(({ stop, rect }, index) => ({ key: stop.key, index, x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 })));

  protected readonly viewportStops = computed(() =>
    this.stopRects().filter(({ stop }) => stop.kind === 'viewport').map(({ stop, rect }) => ({ key: stop.key, rect })));

  protected readonly pathPoints = computed(() => this.markers().map(m => `${m.x},${m.y}`).join(' '));

  /** Markers sit above every item. */
  protected readonly topZ = computed(() => Math.max(0, ...this.items().map(i => i.z ?? 0)) + 1);

  constructor() {
    afterNextRender(() => {
      const el = this.host.nativeElement;
      const measure = () => this.size.set({ w: el.clientWidth, h: el.clientHeight });
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => measure());
      observer.observe(el);
      this.destroyRef.onDestroy(() => observer.disconnect());
    });

    // fit the free camera to the items once the size is known (and again once, when items first arrive)
    effect(() => {
      if (this.camera() || !this.measured()) return;
      const items = this.items();
      untracked(() => {
        if (!this.freeCamera() || (!this.fittedToItems && items.length > 0)) this.fitAll();
      });
    });

    // report the visible canvas rect whenever the camera or the size changes
    effect(() => {
      const cam = this.effectiveCamera();
      const { w, h } = this.size();
      if (!cam || !this.measured()) return;
      const vw = w / cam.zoom;
      const vh = h / cam.zoom;
      this.viewportChanged.emit({ x: cam.x - vw / 2, y: cam.y - vh / 2, w: vw, h: vh, rotation: cam.rotation });
    });
  }

  /*-------------------------- public view commands --------------------------------*/

  public zoomIn(): void {
    this.zoomAround(ZOOM_STEP, this.size().w / 2, this.size().h / 2);
  }

  public zoomOut(): void {
    this.zoomAround(1 / ZOOM_STEP, this.size().w / 2, this.size().h / 2);
  }

  /** Fit all items into the free view. */
  public resetView(): void {
    this.fitAll();
  }

  private fitAll(): void {
    const { w, h } = this.size();
    if (w <= 0 || h <= 0) return;
    const items = this.items();
    this.fittedToItems = items.length > 0;
    const rect: Rect = items.length > 0 ? itemsBounds(items) : { x: 0, y: 0, w, h, rotation: 0 };
    // the free view never turns: an overview is upright
    this.freeCamera.set({ ...cameraForRect({ ...rect, rotation: 0 }, w, h), rotation: 0 });
  }

  /*-------------------------- coordinates --------------------------------*/

  /** The pointer position relative to the host. */
  private hostPoint(event: { clientX: number; clientY: number }): Point {
    const r = this.host.nativeElement.getBoundingClientRect();
    return { x: event.clientX - r.left, y: event.clientY - r.top };
  }

  /** A screen-space vector as a canvas-space vector (undo the camera's rotation and zoom). */
  private toCanvasVector(dx: number, dy: number, cam: Camera): Point {
    const rad = (cam.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return { x: (dx * cos - dy * sin) / cam.zoom, y: (dx * sin + dy * cos) / cam.zoom };
  }

  /** A host-relative point as a canvas point under the given camera. */
  private toCanvasPoint(p: Point, cam: Camera): Point {
    const v = this.toCanvasVector(p.x - this.size().w / 2, p.y - this.size().h / 2, cam);
    return { x: cam.x + v.x, y: cam.y + v.y };
  }

  /*-------------------------- items --------------------------------*/

  protected onItemPointerDown(event: PointerEvent, item: PresentationItem): void {
    if (!this.isEditing()) return; // view mode: the press may start a pan (or a click on content)
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    this.itemDrag = { key: item.key, startX: event.clientX, startY: event.clientY, origX: item.x, origY: item.y, moved: false };
  }

  protected onHandlePointerDown(event: PointerEvent, item: PresentationItem): void {
    event.stopPropagation(); // neither an item drag nor a pan
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    this.itemResize = { key: item.key, startX: event.clientX, startY: event.clientY, origW: item.w, origH: item.h, rotation: item.rotation ?? 0, moved: false };
  }

  protected onItemClick(item: PresentationItem): void {
    if (this.suppressNextClick) { this.suppressNextClick = false; return; }
    if (!this.isEditing()) return;
    this.itemSelected.emit(item);
  }

  /*-------------------------- stop markers --------------------------------*/

  protected onMarkerPointerDown(event: PointerEvent, index: number): void {
    event.stopPropagation();
    if (!this.isEditing()) return;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    this.stopDrag = { index, startX: event.clientX, startY: event.clientY, moved: false };
  }

  protected onMarkerClick(index: number): void {
    if (this.suppressNextClick) { this.suppressNextClick = false; return; }
    const stop = this.stops()[index];
    if (stop) this.stopSelected.emit(stop);
  }

  /** The index of the stop marker under the pointer other than `except`, or -1. */
  private markerIndexAt(clientX: number, clientY: number, except: number): number {
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const attr = (el as HTMLElement).dataset?.['stopIndex'];
      if (attr === undefined) continue;
      const index = Number(attr);
      if (Number.isInteger(index) && index !== except) return index;
    }
    return -1;
  }

  /*-------------------------- surface pan --------------------------------*/

  protected onSurfacePointerDown(event: PointerEvent): void {
    if (this.isControlled()) return;
    const cam = this.freeCamera();
    if (!cam) return;
    if ((event.target as Element | null)?.closest?.(INTERACTIVE)) return; // video controls, links
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    this.pan = { startX: event.clientX, startY: event.clientY, orig: cam };
    this.panning.set(true);
  }

  /*-------------------------- shared move / up --------------------------------*/

  private passedThreshold(startX: number, startY: number, event: PointerEvent): boolean {
    return Math.hypot(event.clientX - startX, event.clientY - startY) > DRAG_THRESHOLD;
  }

  protected onPointerMove(event: PointerEvent): void {
    const cam = this.effectiveCamera();
    if (!cam) return;

    const d = this.itemDrag;
    if (d) {
      if (!d.moved && this.passedThreshold(d.startX, d.startY, event)) d.moved = true;
      if (d.moved) {
        const v = this.toCanvasVector(event.clientX - d.startX, event.clientY - d.startY, cam);
        this.dragPos.set({ key: d.key, x: Math.round(d.origX + v.x), y: Math.round(d.origY + v.y) });
      }
      return;
    }

    const r = this.itemResize;
    if (r) {
      if (!r.moved && this.passedThreshold(r.startX, r.startY, event)) r.moved = true;
      if (r.moved) {
        // the handle moves in the item's own (rotated) frame
        const v = this.toCanvasVector(event.clientX - r.startX, event.clientY - r.startY, { ...cam, rotation: cam.rotation - r.rotation });
        this.dragSize.set({
          key: r.key,
          w: Math.max(MIN_ITEM_SIZE, Math.round(r.origW + v.x)),
          h: Math.max(MIN_ITEM_SIZE, Math.round(r.origH + v.y)),
        });
      }
      return;
    }

    const s = this.stopDrag;
    if (s) {
      if (!s.moved && this.passedThreshold(s.startX, s.startY, event)) {
        s.moved = true;
        this.draggingStop.set(s.index);
      }
      if (s.moved) this.dropTarget.set(this.markerIndexAt(event.clientX, event.clientY, s.index));
      return;
    }

    const p = this.pan;
    if (p) {
      const v = this.toCanvasVector(event.clientX - p.startX, event.clientY - p.startY, p.orig);
      this.freeCamera.set({ ...p.orig, x: p.orig.x - v.x, y: p.orig.y - v.y });
    }
  }

  protected onPointerUp(event: PointerEvent): void {
    const d = this.itemDrag;
    const pos = this.dragPos();
    if (d && d.moved && pos) {
      this.itemMoved.emit({ key: d.key, x: pos.x, y: pos.y });
      this.suppressNextClick = true; // the trailing click ends a drag, it is not a tap
    }

    const r = this.itemResize;
    const size = this.dragSize();
    if (r && r.moved && size) {
      this.itemResized.emit({ key: r.key, w: size.w, h: size.h });
      this.suppressNextClick = true;
    }

    const s = this.stopDrag;
    if (s && s.moved) {
      const to = this.markerIndexAt(event.clientX, event.clientY, s.index);
      if (to >= 0) this.stopMoved.emit({ from: s.index, to });
      this.suppressNextClick = true;
    }

    this.onPointerCancel();
  }

  protected onPointerCancel(): void {
    this.itemDrag = null;
    this.itemResize = null;
    this.stopDrag = null;
    this.pan = null;
    this.dragPos.set(null);
    this.dragSize.set(null);
    this.draggingStop.set(-1);
    this.dropTarget.set(-1);
    this.panning.set(false);
  }

  /*-------------------------- zoom --------------------------------*/

  protected onWheel(event: WheelEvent): void {
    if (this.isControlled()) return;
    event.preventDefault();
    const p = this.hostPoint(event);
    this.zoomAround(event.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP, p.x, p.y);
  }

  /** Zoom the free view by `factor`, keeping the canvas point under the host point (sx, sy) in place. */
  private zoomAround(factor: number, sx: number, sy: number): void {
    const cam = this.freeCamera();
    if (this.isControlled() || !cam || !this.measured()) return;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cam.zoom * factor));
    if (zoom === cam.zoom) return;
    const anchor = this.toCanvasPoint({ x: sx, y: sy }, cam);
    const v = this.toCanvasVector(sx - this.size().w / 2, sy - this.size().h / 2, { ...cam, zoom });
    this.freeCamera.set({ ...cam, zoom, x: anchor.x - v.x, y: anchor.y - v.y });
  }
}
