import { afterNextRender, Component, DestroyRef, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type * as FabricNS from 'fabric';
import type { Canvas, FabricObject, Line, TPointerEvent, TPointerEventInfo, XY } from 'fabric';

import { ENV } from '@okr/shared-config';
import {
  DrawingDocument, DrawingHistory, DrawingOrientation, drawingOrientation, DrawingPageSize, drawingPayload, isAllowedImageUrl, orientDrawingPage,
  readMetadataFromSvg, sanitizeDrawingDocument, sanitizeSvgForImport, stripXmlInvalidChars, SVG_DROPPED_INVALID, toSvgWithMetadata,
} from '@okr/instruments-vectordraw-util';

import { DrawingChangeDebouncer } from './drawing-change-debouncer';
import { DrawingLoadState, DrawingLoadTarget } from './drawing-load-state';
import { moveContentToPage } from './drawing-page';
import { DrawingToolbar } from './drawing-toolbar';
import { dashArray, DEFAULT_DRAWING_PROPS, DrawingAction, DrawingProps, DrawingTool } from './drawing-tools';
import { DrawingUiI18n } from './drawing-ui-i18n';

type FabricModule = typeof FabricNS;
/** One undo step: the page size and the objects (turning the page can be undone like any other change). */
interface CanvasSnapshot extends DrawingPageSize { objects: unknown[] }
type ShapeTool = 'line' | 'arrow' | 'rect' | 'ellipse';
const SHAPE_TOOLS: DrawingTool[] = ['line', 'arrow', 'rect', 'ellipse'];
const CHANGE_DEBOUNCE_MS = 3000;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 20;
/** Fabric 7 defaults origins to center; this component positions everything by its top-left corner. */
const TOP_LEFT = { originX: 'left', originY: 'top' } as const;

/**
 * Fabric.js drawing surface (spec 1.239 §7.1). Dumb: the document comes in as `drawing`, changes go out
 * as `drawingChange` (debounced 3 s) and `dirty` (true on the first change after a load or `markSaved()`).
 * Fabric is loaded ONLY here, with `await import('fabric')` — never import it statically anywhere.
 * The logical drawing area is `width`×`height`; the canvas element fills its container and zooms/pans over it.
 *
 * CONSUMERS MUST call `flush()` before closing / destroying the editor: a change still inside the 3 s debounce is
 * emitted only by `flush()` — it is dropped on destroy (Angular rejects emits from a destroyed component).
 */
@Component({
  selector: 'okr-drawing-canvas',
  standalone: true,
  imports: [DrawingToolbar],
  host: {
    '(document:keydown)': 'onKeyDown($event)',
    '(document:keyup)': 'onKeyUp($event)',
    '(document:paste)': 'onPaste($event)',
  },
  styles: [`
    :host { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 240px; }
    .stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; touch-action: none;
      background: var(--ion-color-step-100, #e5e7eb); }
    .hint { position: absolute; left: 8px; bottom: 8px; padding: 4px 10px; border-radius: 8px; font-size: .85rem; pointer-events: none;
      background: rgba(0, 0, 0, .6); color: #fff; }
    .state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--ion-color-medium-shade); }
  `],
  template: `
    @if (mode() === 'edit') {
      <okr-drawing-toolbar [tool]="tool()" [props]="props()" [canUndo]="canUndo()" [canRedo]="canRedo()" [hasSelection]="hasSelection()"
        [orientation]="orientation()" [i18n]="i18n()" (toolChange)="setTool($event)" (propChange)="setProps($event)" (action)="runAction($event)" />
    }
    <div class="stage" #stage (dragover)="onDragOver($event)" (drop)="onDrop($event)">
      @if (!ready()) { <div class="state">{{ loadError() ? i18n().loadFailed() : i18n().loading() }}</div> }
      @if (ready() && mode() === 'edit' && tool() === 'polygon') { <div class="hint">{{ i18n().polygon_hint() }}</div> }
    </div>
  `,
})
export class DrawingCanvas {
  public readonly drawing = input.required<DrawingDocument>();
  public readonly mode = input<'view' | 'edit'>('view');
  public readonly i18n = input.required<DrawingUiI18n>();

  public readonly drawingChange = output<DrawingDocument>();
  public readonly dirty = output<boolean>();
  /** The image tool was chosen: the consumer picks/uploads an image and calls `addImage(url)`. */
  public readonly imageRequest = output<void>();
  /**
   * Files were dropped on the canvas or pasted (edit mode only). The consumer imports them like picked files
   * (pictures are uploaded and placed with `addImage(url)`; SVG and drawings via `importSvg` / `loadDocument`).
   */
  public readonly filesImport = output<File[]>();
  /** The first document is shown and the canvas takes edits (once per canvas). */
  public readonly loaded = output<void>();

  protected readonly ready = signal(false);
  protected readonly loadError = signal(false);
  protected readonly tool = signal<DrawingTool>('select');
  protected readonly props = signal<DrawingProps>(DEFAULT_DRAWING_PROPS);
  protected readonly canUndo = signal(false);
  protected readonly canRedo = signal(false);
  protected readonly hasSelection = signal(false);
  protected readonly orientation = signal<DrawingOrientation | undefined>(undefined);

  private readonly stage = viewChild.required<ElementRef<HTMLDivElement>>('stage');
  /** Origins image URLs may point to (imgix and the app itself); everything else is dropped on load, import and export. */
  private readonly imageOrigins = imageOriginsOf(inject(ENV).services.imgixBaseUrl);
  private fabric?: FabricModule;
  private canvas?: Canvas;
  private resizeObserver?: ResizeObserver;
  private destroyed = false;
  private readonly history = new DrawingHistory<string>();
  private base: DrawingDocument | undefined;
  private lastPayload = '';
  private isDirty = false;
  private readonly changes = new DrawingChangeDebouncer(CHANGE_DEBOUNCE_MS, () => this.emitChange());
  /** Load sequencing (current load, revert target); while it is not idle, undo/redo/flush/emit/markSaved do nothing. */
  private readonly loads = new DrawingLoadState<DrawingDocument>(this.changes);
  private changeQueued = false;
  private restoring = false;
  private restoreSeq = 0;
  private loadAbort?: AbortController;
  private lastInputPayload = '';
  private userZoomed = false;
  private exporting = false;
  // pointer interaction state
  private spaceDown = false;
  private panning = false;
  private lastPan?: XY;
  private erasing = false;
  private shape?: { tool: ShapeTool; origin: XY; preview: FabricObject };
  private polygon: XY[] = [];
  private polygonPreview?: FabricObject;
  private readonly touches = new Map<number, XY>();
  private gesture?: { dist: number; mid: XY };
  private gestureUsed = false;

  public constructor() {
    afterNextRender(() => void this.init());
    effect(() => {
      const doc = this.drawing();
      if (this.ready()) untracked(() => void this.loadIfForeign(doc));
    });
    effect(() => {
      this.mode();
      this.tool();
      if (this.ready()) untracked(() => this.applyMode());
    });
    effect(() => {
      const { snap, gridSize } = this.props();
      if (this.ready() && (snap || gridSize)) this.canvas?.requestRenderAll();
    });
    inject(DestroyRef).onDestroy(() => this.dispose());
  }

  // ---------------------------------------------------------------- public API

  /** The current content as a native document (no `meta`; the save path adds it). */
  public getDocument(): DrawingDocument {
    const base = this.requireBase();
    return {
      format: base.format,
      version: base.version,
      width: base.width,
      height: base.height,
      background: base.background,
      fabric: { version: this.fabric?.version ?? '', objects: (JSON.parse(this.snapshot()) as CanvasSnapshot).objects },
    };
  }

  /**
   * Emits a pending (debounced) `drawingChange` immediately and returns the current document. Call it before closing
   * the editor — see the class comment. Returns undefined (and emits nothing) before the canvas is ready, after
   * destroy, and while a new document is loading — the canvas then holds neither the old nor the new document.
   */
  public flush(): DrawingDocument | undefined {
    if (!this.canvas || !this.base || this.destroyed || !this.loads.idle) return undefined;
    this.changes.flush();
    return this.getDocument();
  }

  /**
   * Shows another document now (a restored version), sanitised like every load. Resolves true when it is shown;
   * false when it was superseded, failed (the previous document stays) or the canvas is not ready. Emits no change:
   * the consumer reads the result with `getDocument()` and passes it back as the `drawing` input (no reload then).
   */
  public async loadDocument(doc: DrawingDocument): Promise<boolean> {
    if (!this.canvas || this.destroyed) return false;
    try {
      return await this.load(doc);
    } catch (e) {
      console.error('DrawingCanvas.loadDocument failed', e);
      return false;
    }
  }

  /** Resets `dirty` after the consumer has saved. Does nothing while a document is loading. */
  public markSaved(): void {
    if (!this.loads.idle) return;
    this.changes.cancel();
    this.lastPayload = drawingPayload(this.getDocument());
    if (this.isDirty) {
      this.isDirty = false;
      this.dirty.emit(false);
    }
  }

  /** Fabric's SVG of the logical drawing area with the native document embedded (re-imports editable). */
  public exportSvg(): string {
    const canvas = this.requireCanvas();
    const base = this.requireBase();
    const svg = this.withExportState(() =>
      canvas.toSVG({ width: `${base.width}`, height: `${base.height}`, viewBox: { x: 0, y: 0, width: base.width, height: base.height } }),
    );
    // single choke point: Fabric writes ids and font names into the markup unescaped (spec 1.239 review)
    // a single XML-invalid character (U+000B from a Word paste …) would make the whole export unparseable
    const { svg: clean, dropped } = sanitizeSvgForImport(stripXmlInvalidChars(svg), this.imageOrigins);
    if (dropped.includes(SVG_DROPPED_INVALID)) throw new Error('svg export failed');
    // sanitiser drops all <metadata> and CDATA; the native document is embedded afterwards via the DOM (S11)
    return stripXmlInvalidChars(toSvgWithMetadata(clean, this.getDocument()));
  }

  public async exportPng(scale = 2): Promise<Blob> {
    const canvas = this.requireCanvas();
    const base = this.requireBase();
    const blob = await this.withExportState(() =>
      canvas.toBlob({ format: 'png', multiplier: scale, left: 0, top: 0, width: base.width, height: base.height, enableRetinaScaling: false }),
    );
    if (!blob) throw new Error('png export failed');
    return blob;
  }

  /** Places an image (an imgix/Storage URL, never base64) centred in the drawing, at most half its size. */
  public async addImage(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url) || !isAllowedImageUrl(url, this.imageOrigins)) throw new Error('image url not allowed');
    const f = this.requireFabric();
    const canvas = this.requireCanvas();
    const base = this.requireBase();
    const img = await f.FabricImage.fromURL(url, { crossOrigin: 'anonymous' });
    const scale = Math.min(1, (base.width * 0.5) / (img.width || 1), (base.height * 0.5) / (img.height || 1));
    img.scale(scale);
    img.set({ ...TOP_LEFT, left: (base.width - img.getScaledWidth()) / 2, top: (base.height - img.getScaledHeight()) / 2 });
    canvas.add(img);
    this.setTool('select');
    canvas.setActiveObject(img);
    canvas.requestRenderAll();
  }

  /**
   * Imports an SVG. An exported okr drawing (embedded native document) REPLACES the content losslessly;
   * any other SVG is sanitised and added as one group. Returns the names of dropped features
   * (`sanitizeSvgForImport`), `['invalid']` when nothing could be read.
   */
  public async importSvg(svg: string): Promise<string[]> {
    const f = this.requireFabric();
    const canvas = this.requireCanvas();
    const native = readMetadataFromSvg(svg);
    if (native) {
      if (await this.load(native)) {
        this.lastPayload = '';
        this.recordChange();
      }
      return [];
    }
    const { svg: clean, dropped } = sanitizeSvgForImport(svg, this.imageOrigins);
    if (!clean) return dropped;
    const { objects, options } = await f.loadSVGFromString(clean, undefined, { crossOrigin: 'anonymous' });
    const items = objects.filter((o): o is FabricObject => !!o && this.imagesAllowed(o));
    if (items.length < objects.filter((o) => !!o).length && !dropped.includes('image')) dropped.push('image');
    if (items.length === 0) return dropped;
    const base = this.requireBase();
    const group = f.util.groupSVGElements(items, options);
    const scale = Math.min(1, (base.width * 0.9) / (group.width || 1), (base.height * 0.9) / (group.height || 1));
    group.scale(scale);
    group.set({ ...TOP_LEFT, left: (base.width - group.getScaledWidth()) / 2, top: (base.height - group.getScaledHeight()) / 2 });
    canvas.add(group);
    this.setTool('select');
    canvas.setActiveObject(group);
    canvas.requestRenderAll();
    return dropped;
  }

  public undo(): void {
    if (!this.loads.idle) return;
    const snap = this.history.undo();
    if (snap !== undefined) void this.restore(snap);
  }

  public redo(): void {
    if (!this.loads.idle) return;
    const snap = this.history.redo();
    if (snap !== undefined) void this.restore(snap);
  }

  // ---------------------------------------------------------------- toolbar

  protected setTool(tool: DrawingTool): void {
    this.cancelInteraction();
    if (tool === 'image') {
      this.imageRequest.emit();
      return;
    }
    this.tool.set(tool);
    if (tool !== 'select') this.canvas?.discardActiveObject();
    this.canvas?.requestRenderAll();
  }

  protected setProps(change: Partial<DrawingProps>): void {
    this.props.update((p) => ({ ...p, ...change }));
    const canvas = this.canvas;
    if (!canvas) return;
    this.applyBrush();
    const targets = canvas.getActiveObjects();
    if (targets.length === 0 || !('stroke' in change || 'fill' in change || 'strokeWidth' in change || 'dash' in change || 'opacity' in change || 'fontSize' in change)) return;
    const p = this.props();
    const f = this.requireFabric();
    for (const obj of targets) {
      if (obj instanceof f.Textbox) {
        obj.set({ fill: p.stroke, opacity: p.opacity, fontSize: p.fontSize });
      } else {
        const closed = !(obj instanceof f.Line) && !(obj instanceof f.Path) && !(obj instanceof f.Polyline && !(obj instanceof f.Polygon));
        obj.set({ stroke: p.stroke, strokeWidth: p.strokeWidth, strokeDashArray: dashArray(p.dash, p.strokeWidth), opacity: p.opacity });
        if (closed && 'fill' in change) obj.set({ fill: p.fill || null });
      }
      obj.setCoords();
    }
    canvas.requestRenderAll();
    this.queueChange();
  }

  protected runAction(action: DrawingAction): void {
    switch (action) {
      case 'undo': return this.undo();
      case 'redo': return this.redo();
      case 'delete': return this.deleteSelection();
      case 'duplicate': return void this.duplicateSelection();
      case 'front': return this.reorder(true);
      case 'back': return this.reorder(false);
      case 'group': return this.group();
      case 'ungroup': return this.ungroup();
      case 'zoomIn': return this.zoomBy(1.25);
      case 'zoomOut': return this.zoomBy(0.8);
      case 'fit': return this.fit();
      case 'landscape':
      case 'portrait': return this.setOrientation(action);
    }
  }

  // ---------------------------------------------------------------- keyboard

  protected onKeyDown(e: KeyboardEvent): void {
    if (this.mode() !== 'edit' || !this.canvas || this.isTyping(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.code === 'Space') {
      this.spaceDown = true;
      if (!this.eventTarget(e)?.closest('button')) e.preventDefault();   // a focused button keeps its space activation
      return;
    }
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? this.redo() : this.undo(); }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); return this.redo(); }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); return void this.duplicateSelection(); }
    if (e.key === 'Delete' || e.key === 'Backspace') { if (this.hasSelection()) { e.preventDefault(); this.deleteSelection(); } return; }
    if (e.key === 'Enter' && this.polygon.length) return this.finishPolygon(true);
    if (e.key === 'Escape') { this.cancelInteraction(); this.canvas.discardActiveObject(); this.canvas.requestRenderAll(); }
  }

  protected onKeyUp(e: KeyboardEvent): void {
    if (e.code === 'Space') this.spaceDown = false;
  }

  // ---------------------------------------------------------------- paste / drop

  /** Pasted files (a copied picture) go to the consumer; pasted text stays with the field or text box being edited. */
  protected onPaste(e: ClipboardEvent): void {
    if (this.mode() !== 'edit' || !this.ready()) return;
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length === 0) return;
    const t = this.eventTarget(e);
    if (t && (t.isContentEditable || ['INPUT', 'SELECT'].includes(t.tagName))) return;   // a form field elsewhere on the page
    e.preventDefault();
    this.filesImport.emit(files);
  }

  protected onDragOver(e: DragEvent): void {
    if (this.mode() !== 'edit' || !this.ready() || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();   // allows the drop
    e.dataTransfer.dropEffect = 'copy';
  }

  protected onDrop(e: DragEvent): void {
    if (this.mode() !== 'edit' || !this.ready()) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();   // never let the browser open the file instead
    this.filesImport.emit(files);
  }

  /** The real target, also inside shadow DOM (Ionic inputs). */
  private eventTarget(e: Event): HTMLElement | undefined {
    const t = e.composedPath()[0] ?? e.target;
    return t instanceof HTMLElement ? t : undefined;
  }

  private isTyping(e: KeyboardEvent): boolean {
    const t = this.eventTarget(e);
    if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return true;
    const active = this.canvas?.getActiveObject() as { isEditing?: boolean } | undefined;
    return !!active?.isEditing;
  }

  // ---------------------------------------------------------------- lifecycle

  private async init(): Promise<void> {
    try {
      const fabric = await import('fabric');
      if (this.destroyed) return;
      this.fabric = fabric;
      const stage = this.stage().nativeElement;
      const el = document.createElement('canvas');
      stage.prepend(el);
      const canvas = new fabric.Canvas(el, { preserveObjectStacking: true, width: stage.clientWidth || 300, height: stage.clientHeight || 150 });
      this.canvas = canvas;
      this.wireCanvas(canvas);
      this.wireTouch(stage);
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(stage);
      await this.load(this.drawing());
      if (this.destroyed) return;
      this.ready.set(true);
      this.loaded.emit();
    } catch (e) {
      console.error('DrawingCanvas: fabric failed to load', e);
      this.loadError.set(true);
    }
  }

  private dispose(): void {
    this.destroyed = true;
    this.loadAbort?.abort();
    this.changes.cancel();   // outputs are already destroyed here: the consumer must flush() before closing
    this.resizeObserver?.disconnect();
    void this.canvas?.dispose();
    this.canvas = undefined;
  }

  /** Reloads only when the input is not what this canvas last emitted/holds (the consumer echoes our output back). */
  private async loadIfForeign(doc: DrawingDocument): Promise<void> {
    const payload = drawingPayload(doc);
    if (payload === this.lastPayload || payload === this.lastInputPayload || payload === drawingPayload(this.getDocument())) return;
    await this.load(doc);
  }

  /**
   * Loads a document; it is untrusted (any member can write a version file) and is sanitised first. Resolves true when
   * the document is shown, false when the load was superseded, aborted or reverted (sequencing: DrawingLoadState).
   */
  private async load(raw: DrawingDocument): Promise<boolean> {
    this.requireCanvas();
    ++this.restoreSeq;   // a pending undo/redo must not land on the new document
    const { doc, dropped } = sanitizeDrawingDocument(raw, this.imageOrigins);
    if (dropped.length) console.warn('DrawingCanvas: dropped unsupported drawing content', dropped);
    this.lastInputPayload = drawingPayload(raw);
    this.cancelInteraction();
    // also drops a pending edit of the old document; the shown document is read only if no other load is in flight
    const seq = this.loads.begin(() => (this.base ? { base: this.base, snapshot: this.history.current() ?? this.snapshot() } : undefined));
    this.base = doc;
    this.history.reset();   // the old document's history must never be restored onto the new one
    this.updateUndoState();
    let loaded: boolean;
    try {
      loaded = await this.loadObjects(doc.fabric.objects);
    } catch (e) {
      if (this.destroyed) return false;
      const failure = this.loads.fail(seq);
      if (failure.kind === 'stale') return false;
      if (failure.kind === 'rethrow') {   // nothing shown yet (first load): init() shows loadFailed
        this.loads.abandon(seq);
        throw e;
      }
      console.error('DrawingCanvas: document failed to load, keeping the previous one', e);
      await this.revertLoad(seq, failure.target);
      return false;
    }
    if (!loaded) {   // aborted (destroy or a newer load)
      this.loads.abandon(seq);
      return false;
    }
    if (this.destroyed || !this.loads.isCurrent(seq)) return false;
    this.showLoaded();
    const snapshot = this.snapshot();
    this.loads.succeed(seq, { base: doc, snapshot });
    this.history.reset(snapshot);
    this.updateUndoState();
    this.lastPayload = drawingPayload(this.getDocument());
    if (this.isDirty) {
      this.isDirty = false;
      this.dirty.emit(false);
    }
    return true;
  }

  /** Post-load steps shared by load() and revertLoad(): background, mode, fitted view. */
  private showLoaded(): void {
    const canvas = this.requireCanvas();
    this.orientation.set(drawingOrientation(this.requireBase()));
    canvas.backgroundColor = '';
    this.applyMode();
    this.userZoomed = false;
    this.fit();
  }

  private wireCanvas(canvas: Canvas): void {
    const changed = () => this.queueChange();
    canvas.on('object:added', (e) => { this.applyObjectFlags(e.target); changed(); });
    canvas.on('object:removed', changed);
    canvas.on('object:modified', changed);
    canvas.on('text:editing:exited', (e) => {
      const t = e.target as { text?: string } & FabricObject;
      if (!t.text?.trim()) canvas.remove(t);
      changed();
    });
    canvas.on('path:created', (e) => {
      if (this.gestureUsed) { canvas.remove(e.path); return; }
      const p = this.props();
      e.path.set({ opacity: p.opacity, strokeDashArray: dashArray(p.dash, p.strokeWidth) });
    });
    canvas.on('object:moving', (e) => {
      const { snap, gridSize } = this.props();
      if (!snap) return;
      e.target.set({ left: Math.round((e.target.left ?? 0) / gridSize) * gridSize, top: Math.round((e.target.top ?? 0) / gridSize) * gridSize });
    });
    const selection = () => this.onSelection();
    canvas.on('selection:created', selection);
    canvas.on('selection:updated', selection);
    canvas.on('selection:cleared', selection);
    canvas.on('before:render', ({ ctx }) => this.paintArea(ctx));
    canvas.on('mouse:down', (o) => this.onDown(o));
    canvas.on('mouse:move', (o) => this.onMove(o));
    canvas.on('mouse:up', () => this.onUp());
    canvas.on('mouse:dblclick', () => { if (this.polygon.length) this.finishPolygon(false); });
    canvas.on('mouse:wheel', (o) => {
      const e = o.e as WheelEvent;
      e.preventDefault();
      e.stopPropagation();
      this.zoomBy(0.999 ** e.deltaY, canvas.getViewportPoint(e));
    });
  }

  // ---------------------------------------------------------------- pointer tools

  private onDown(o: TPointerEventInfo<TPointerEvent>): void {
    if (this.gesture) return;
    const e = o.e as MouseEvent;
    if (this.spaceDown || e.button === 1) {
      this.panning = true;
      this.lastPan = o.viewportPoint;
      return;
    }
    if (this.mode() !== 'edit') return;
    const p = this.snapPoint(o.scenePoint);
    const tool = this.tool();
    if (tool === 'eraser') {
      this.erasing = true;
      this.erase(o.target);
    } else if (SHAPE_TOOLS.includes(tool)) {
      this.startShape(tool as ShapeTool, p);
    } else if (tool === 'polygon') {
      this.addPolygonPoint(p);
    } else if (tool === 'text') {
      this.addText(p);
    }
  }

  private onMove(o: TPointerEventInfo<TPointerEvent>): void {
    const canvas = this.canvas;
    if (!canvas || this.gesture) return;
    if (this.panning && this.lastPan) {
      const v = o.viewportPoint;
      canvas.relativePan(new (this.requireFabric().Point)(v.x - this.lastPan.x, v.y - this.lastPan.y));
      this.lastPan = v;
      this.userZoomed = true;
      return;
    }
    if (this.erasing) return this.erase(o.target);
    if (this.shape) return this.updateShape(this.snapPoint(o.scenePoint));
    if (this.polygon.length) this.updatePolygonPreview(this.snapPoint(o.scenePoint));
  }

  private onUp(): void {
    this.panning = false;
    this.erasing = false;
    if (this.shape) this.finishShape();
  }

  private erase(target: FabricObject | undefined): void {
    if (target && target !== this.shape?.preview) this.canvas?.remove(target);
  }

  private startShape(tool: ShapeTool, p: XY): void {
    const f = this.requireFabric();
    const s = this.strokeOptions(tool === 'rect' || tool === 'ellipse');
    const preview: FabricObject =
      tool === 'line' ? new f.Line([p.x, p.y, p.x, p.y], s)
      : tool === 'arrow' ? new f.Polyline(arrowPoints(p, p, s.strokeWidth), { ...s, fill: null })
      : tool === 'rect' ? new f.Rect({ ...s, left: p.x, top: p.y, width: 0, height: 0 })
      : new f.Ellipse({ ...s, left: p.x, top: p.y, rx: 0, ry: 0 });
    this.shape = { tool, origin: p, preview };
    this.requireCanvas().add(preview);
  }

  private updateShape(p: XY): void {
    const canvas = this.requireCanvas();
    const shape = this.shape;
    if (!shape) return;
    const { origin, preview } = shape;
    const left = Math.min(origin.x, p.x);
    const top = Math.min(origin.y, p.y);
    const w = Math.abs(p.x - origin.x);
    const h = Math.abs(p.y - origin.y);
    if (shape.tool === 'line') (preview as Line).set({ x2: p.x, y2: p.y });
    else if (shape.tool === 'rect') preview.set({ left, top, width: w, height: h });
    else if (shape.tool === 'ellipse') preview.set({ left, top, rx: w / 2, ry: h / 2 });
    else {
      const f = this.requireFabric();
      const next = new f.Polyline(arrowPoints(origin, p, preview.strokeWidth ?? 1), { ...this.strokeOptions(false), fill: null });
      canvas.remove(preview);
      canvas.add(next);
      shape.preview = next;
    }
    shape.preview.setCoords();
    canvas.requestRenderAll();
  }

  private finishShape(): void {
    const shape = this.shape;
    this.shape = undefined;
    if (!shape) return;
    const { width = 0, height = 0 } = shape.preview;
    if (Math.max(width, height) < 3) {
      this.restoring = true;
      this.canvas?.remove(shape.preview);
      this.restoring = false;
      return;
    }
    shape.preview.excludeFromExport = false;
    this.applyObjectFlags(shape.preview);
    this.recordChange();
  }

  private addPolygonPoint(p: XY): void {
    const first = this.polygon[0];
    const last = this.polygon[this.polygon.length - 1];
    const near = 12 / this.requireCanvas().getZoom();
    if (first && this.polygon.length >= 3 && Math.hypot(p.x - first.x, p.y - first.y) < near) return this.finishPolygon(true);
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 2) return;
    this.polygon.push(p);
    this.updatePolygonPreview(p);
  }

  private updatePolygonPreview(cursor: XY): void {
    const canvas = this.requireCanvas();
    const f = this.requireFabric();
    this.restoring = true;
    if (this.polygonPreview) canvas.remove(this.polygonPreview);
    this.polygonPreview = new f.Polyline([...this.polygon, cursor], { ...this.strokeOptions(false), fill: null, selectable: false, evented: false });
    canvas.add(this.polygonPreview);
    this.restoring = false;
    canvas.requestRenderAll();
  }

  private finishPolygon(closed: boolean): void {
    const canvas = this.requireCanvas();
    const f = this.requireFabric();
    const points = this.polygon;
    this.cancelInteraction();
    if (points.length < (closed ? 3 : 2)) return;
    const s = this.strokeOptions(closed);
    canvas.add(closed ? new f.Polygon(points, { ...s, excludeFromExport: false }) : new f.Polyline(points, { ...s, fill: null, excludeFromExport: false }));
    canvas.requestRenderAll();
  }

  private addText(p: XY): void {
    const f = this.requireFabric();
    const canvas = this.requireCanvas();
    const { stroke, opacity, fontSize } = this.props();
    const text = new f.Textbox(this.i18n().text_placeholder() || 'Text', { ...TOP_LEFT, left: p.x, top: p.y, width: fontSize * 10, fontSize, fill: stroke, opacity });
    canvas.add(text);
    this.tool.set('select');
    this.applyMode();
    canvas.setActiveObject(text);
    text.enterEditing();
    text.selectAll();
    canvas.requestRenderAll();
  }

  /** Drops a half-drawn shape or polygon without recording it. */
  private cancelInteraction(): void {
    const canvas = this.canvas;
    this.restoring = true;
    if (this.shape) canvas?.remove(this.shape.preview);
    if (this.polygonPreview) canvas?.remove(this.polygonPreview);
    this.restoring = false;
    this.shape = undefined;
    this.polygonPreview = undefined;
    this.polygon = [];
  }

  // ---------------------------------------------------------------- object actions

  private deleteSelection(): void {
    const canvas = this.requireCanvas();
    const items = canvas.getActiveObjects();
    canvas.discardActiveObject();
    canvas.remove(...items);
    canvas.requestRenderAll();
  }

  private async duplicateSelection(): Promise<void> {
    const canvas = this.requireCanvas();
    const f = this.requireFabric();
    const items = canvas.getActiveObjects();
    if (items.length === 0) return;
    canvas.discardActiveObject();   // restores absolute coordinates of a multi-selection
    const clones = await Promise.all(items.map((o) => o.clone()));
    for (const c of clones) {
      c.set({ left: (c.left ?? 0) + 20, top: (c.top ?? 0) + 20 });
      canvas.add(c);
    }
    canvas.setActiveObject(clones.length === 1 ? clones[0] : new f.ActiveSelection(clones, { canvas }));
    canvas.requestRenderAll();
  }

  private reorder(front: boolean): void {
    const canvas = this.requireCanvas();
    const items = canvas.getActiveObjects();
    for (const o of front ? items : [...items].reverse()) {
      if (front) canvas.bringObjectToFront(o);
      else canvas.sendObjectToBack(o);
    }
    canvas.requestRenderAll();
    this.queueChange();
  }

  private group(): void {
    const canvas = this.requireCanvas();
    const f = this.requireFabric();
    const items = canvas.getActiveObjects();
    if (items.length < 2) return;
    canvas.discardActiveObject();
    this.restoring = true;
    canvas.remove(...items);
    const group = new f.Group(items);
    canvas.add(group);
    this.restoring = false;
    canvas.setActiveObject(group);
    canvas.requestRenderAll();
    this.recordChange();
  }

  private ungroup(): void {
    const canvas = this.requireCanvas();
    const f = this.requireFabric();
    const group = canvas.getActiveObject();
    if (!(group instanceof f.Group) || group instanceof f.ActiveSelection) return;
    canvas.discardActiveObject();
    this.restoring = true;
    const items = group.removeAll();
    canvas.remove(group);
    canvas.add(...items);
    this.restoring = false;
    canvas.setActiveObject(new f.ActiveSelection(items, { canvas }));
    canvas.requestRenderAll();
    this.recordChange();
  }

  // ---------------------------------------------------------------- page

  /** Turns the page (width and height swapped); the content stays upright and on the page. */
  private setOrientation(orientation: DrawingOrientation): void {
    const canvas = this.canvas;
    const base = this.base;
    if (!canvas || !base || !this.loads.idle || this.restoring || drawingOrientation(base) === orientation) return;
    this.cancelInteraction();
    canvas.discardActiveObject();   // restores absolute coordinates of a multi-selection
    const size = orientDrawingPage(base, orientation);
    moveContentToPage(canvas.getObjects(), base, size);
    this.setPageSize(size);
    this.recordChange();
  }

  /** Shows the page in this size; does nothing when it has it already (the user's zoom stays then). */
  private setPageSize({ width, height }: DrawingPageSize): void {
    const base = this.requireBase();
    if (base.width === width && base.height === height) return;
    this.base = { ...base, width, height };
    this.orientation.set(drawingOrientation(this.base));
    this.fit();
  }

  // ---------------------------------------------------------------- history and change output

  private snapshot(): string {
    // canvas.toObject (not obj.toObject): it realises multi-selection transforms and skips the previews (excludeFromExport)
    const { width, height } = this.requireBase();
    const objects = (this.canvas?.toObject().objects ?? []) as unknown[];
    return JSON.stringify({ width, height, objects } satisfies CanvasSnapshot);
  }

  private queueChange(): void {
    if (this.restoring || this.shape || this.changeQueued) return;
    this.changeQueued = true;
    queueMicrotask(() => {
      this.changeQueued = false;
      if (!this.restoring && !this.destroyed) this.recordChange();
    });
  }

  private recordChange(): void {
    const snap = this.snapshot();
    if (snap === this.history.current()) return;
    this.history.push(snap);
    this.updateUndoState();
    this.changed();
  }

  private changed(): void {
    if (!this.isDirty) {
      this.isDirty = true;
      this.dirty.emit(true);
    }
    this.changes.schedule();
  }

  private emitChange(): void {
    if (this.destroyed || !this.canvas || !this.loads.idle) return;   // mid-load the canvas is half old, half new
    const doc = this.getDocument();
    this.lastPayload = drawingPayload(doc);
    this.drawingChange.emit(doc);
  }

  /** False when the object (or anything nested in it) is an image whose source is not on an allowed origin. */
  private imagesAllowed(o: FabricObject): boolean {
    const f = this.requireFabric();
    if (o instanceof f.FabricImage) return isAllowedImageUrl(o.getSrc(), this.imageOrigins);
    if (o instanceof f.Group) return o.getObjects().every((c) => this.imagesAllowed(c));
    return true;
  }

  private async restore(snap: string): Promise<void> {
    const canvas = this.requireCanvas();
    const seq = ++this.restoreSeq;
    this.cancelInteraction();
    canvas.discardActiveObject();
    const { width, height, objects } = JSON.parse(snap) as CanvasSnapshot;
    const loaded = await this.loadObjects(objects);
    if (!loaded || seq !== this.restoreSeq || this.destroyed) return;   // a later undo/redo/load superseded this one
    this.setPageSize({ width, height });
    canvas.backgroundColor = '';
    this.applyMode();
    canvas.requestRenderAll();
    this.updateUndoState();
    this.changed();
  }

  /**
   * After a failed load: back to the committed document (base, objects, history, view) — never to a superseded,
   * half-loaded one (DrawingLoadState). loadFailed if even that fails.
   */
  private async revertLoad(seq: number, target: DrawingLoadTarget<DrawingDocument>): Promise<void> {
    this.base = target.base;
    try {
      const loaded = await this.loadObjects((JSON.parse(target.snapshot) as CanvasSnapshot).objects);
      if (!loaded) {   // aborted (destroy or a newer load)
        this.loads.abandon(seq);
        return;
      }
      if (this.destroyed || !this.loads.reverted(seq)) return;
      this.showLoaded();
      this.history.reset(target.snapshot);
      this.updateUndoState();
      this.requireCanvas().requestRenderAll();
    } catch (e) {
      if (this.destroyed || !this.loads.isCurrent(seq)) return;
      console.error('DrawingCanvas: previous document could not be restored', e);
      this.loads.abandon(seq);
      this.ready.set(false);
      this.loadError.set(true);
    }
  }

  /**
   * Replaces the canvas objects. A newer call aborts the older one (Fabric's loadFromJSON is async: two in
   * flight could otherwise finish out of order). Resolves false when aborted.
   */
  private async loadObjects(objects: unknown[]): Promise<boolean> {
    const canvas = this.requireCanvas();
    this.loadAbort?.abort();
    const abort = new AbortController();
    this.loadAbort = abort;
    this.restoring = true;
    try {
      await canvas.loadFromJSON({ objects }, undefined, { signal: abort.signal });
      return !abort.signal.aborted;
    } catch (e) {
      if (abort.signal.aborted) return false;
      throw e;
    } finally {
      if (this.loadAbort === abort) {
        this.restoring = false;
        this.loadAbort = undefined;
      }
    }
  }

  private updateUndoState(): void {
    this.canUndo.set(this.history.canUndo());
    this.canRedo.set(this.history.canRedo());
  }

  // ---------------------------------------------------------------- mode, selection, props

  private applyMode(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    const edit = this.mode() === 'edit';
    if (!edit) {
      this.cancelInteraction();
      canvas.discardActiveObject();
    }
    canvas.selection = edit && this.tool() === 'select';
    canvas.isDrawingMode = edit && this.tool() === 'pen';
    canvas.defaultCursor = edit && this.tool() !== 'select' ? 'crosshair' : 'default';
    this.applyBrush();
    for (const o of canvas.getObjects()) this.applyObjectFlags(o);
    canvas.requestRenderAll();
  }

  private applyObjectFlags(o: FabricObject): void {
    if (o === this.shape?.preview || o === this.polygonPreview) return;
    const edit = this.mode() === 'edit';
    const tool = this.tool();
    o.selectable = edit && tool === 'select';
    o.evented = edit && (tool === 'select' || tool === 'eraser');
    if ('editable' in o) (o as { editable: boolean }).editable = edit;
  }

  private applyBrush(): void {
    const canvas = this.canvas;
    const f = this.fabric;
    if (!canvas || !f || !canvas.isDrawingMode) return;
    const { stroke, strokeWidth } = this.props();
    if (!(canvas.freeDrawingBrush instanceof f.PencilBrush)) canvas.freeDrawingBrush = new f.PencilBrush(canvas);
    canvas.freeDrawingBrush.color = stroke;
    canvas.freeDrawingBrush.width = strokeWidth;
  }

  private onSelection(): void {
    const canvas = this.canvas;
    const active = canvas?.getActiveObject();
    this.hasSelection.set(!!active);
    if (!active || !this.fabric) return;
    const isText = active instanceof this.fabric.Textbox;
    const color = isText ? active.fill : active.stroke;
    this.props.update((p) => ({
      ...p,
      stroke: typeof color === 'string' && color.startsWith('#') ? color : p.stroke,
      fill: isText ? p.fill : typeof active.fill === 'string' && active.fill.startsWith('#') ? active.fill : '',
      strokeWidth: isText ? p.strokeWidth : active.strokeWidth || p.strokeWidth,
      opacity: active.opacity ?? p.opacity,
      fontSize: isText ? active.fontSize : p.fontSize,
    }));
  }

  private strokeOptions(closed: boolean) {
    const p = this.props();
    return {
      stroke: p.stroke,
      strokeWidth: p.strokeWidth,
      strokeDashArray: dashArray(p.dash, p.strokeWidth),
      opacity: p.opacity,
      fill: closed ? p.fill || null : null,
      strokeUniform: true,
      ...TOP_LEFT,
      selectable: false,
      evented: false,
      excludeFromExport: true,   // cleared when the shape is finished
    };
  }

  private snapPoint(p: XY): XY {
    const { snap, gridSize } = this.props();
    return snap ? { x: Math.round(p.x / gridSize) * gridSize, y: Math.round(p.y / gridSize) * gridSize } : { x: p.x, y: p.y };
  }

  // ---------------------------------------------------------------- viewport

  private resize(): void {
    const canvas = this.canvas;
    const stage = this.stage().nativeElement;
    if (!canvas || !stage.clientWidth || !stage.clientHeight) return;
    canvas.setDimensions({ width: stage.clientWidth, height: stage.clientHeight });
    if (!this.userZoomed) this.fit();
    else canvas.requestRenderAll();
  }

  private fit(): void {
    const canvas = this.canvas;
    const base = this.base;
    if (!canvas || !base) return;
    const z = Math.min(canvas.width / base.width, canvas.height / base.height) * 0.95;
    canvas.setViewportTransform([z, 0, 0, z, (canvas.width - base.width * z) / 2, (canvas.height - base.height * z) / 2]);
    this.userZoomed = false;
  }

  private zoomBy(factor: number, at?: XY): void {
    const canvas = this.canvas;
    const f = this.fabric;
    if (!canvas || !f) return;
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, canvas.getZoom() * factor));
    const point = at ?? { x: canvas.width / 2, y: canvas.height / 2 };
    canvas.zoomToPoint(new f.Point(point.x, point.y), z);
    this.userZoomed = true;
  }

  /** Two-finger pinch zoom and pan; a stroke started by the first finger is discarded. */
  private wireTouch(stage: HTMLElement): void {
    const local = (e: PointerEvent): XY => {
      const r = stage.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const measure = (): { dist: number; mid: XY } => {
      const [a, b] = [...this.touches.values()];
      return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    };
    stage.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      this.touches.set(e.pointerId, local(e));
      if (this.touches.size === 2) {
        this.gesture = measure();
        this.gestureUsed = true;
        this.cancelInteraction();
        this.erasing = false;
      }
    }, { capture: true });
    stage.addEventListener('pointermove', (e) => {
      if (!this.touches.has(e.pointerId)) return;
      this.touches.set(e.pointerId, local(e));
      const canvas = this.canvas;
      if (!this.gesture || this.touches.size !== 2 || !canvas || !this.fabric) return;
      const next = measure();
      this.zoomBy(next.dist / this.gesture.dist, next.mid);
      canvas.relativePan(new this.fabric.Point(next.mid.x - this.gesture.mid.x, next.mid.y - this.gesture.mid.y));
      this.gesture = next;
    }, { capture: true });
    const end = (e: PointerEvent) => {
      if (!this.touches.delete(e.pointerId)) return;
      if (this.touches.size < 2) this.gesture = undefined;
      if (this.touches.size === 0) setTimeout(() => (this.gestureUsed = false));   // after Fabric's own mouse:up / path:created
    };
    stage.addEventListener('pointerup', end, { capture: true });
    stage.addEventListener('pointercancel', end, { capture: true });
  }

  /** Paints the drawing area (background colour, optional grid) under the objects; the rest stays the stage colour. */
  private paintArea(ctx: CanvasRenderingContext2D): void {
    const canvas = this.canvas;
    const base = this.base;
    if (!canvas || !base || this.exporting) return;
    const v = canvas.viewportTransform;
    ctx.save();
    ctx.transform(v[0], v[1], v[2], v[3], v[4], v[5]);
    ctx.fillStyle = base.background;
    ctx.fillRect(0, 0, base.width, base.height);
    const { snap, gridSize } = this.props();
    if (snap && this.mode() === 'edit' && gridSize > 0) {
      ctx.beginPath();
      for (let x = gridSize; x < base.width; x += gridSize) { ctx.moveTo(x, 0); ctx.lineTo(x, base.height); }
      for (let y = gridSize; y < base.height; y += gridSize) { ctx.moveTo(0, y); ctx.lineTo(base.width, y); }
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
      ctx.lineWidth = 1 / canvas.getZoom();
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Runs an export with identity viewport, the real background colour and no grid; restores the view afterwards. */
  private withExportState<T>(run: () => T): T {
    const canvas = this.requireCanvas();
    const vpt = [...canvas.viewportTransform] as typeof canvas.viewportTransform;
    const active = canvas.getActiveObject();
    if (active) canvas.discardActiveObject();
    this.exporting = true;
    canvas.backgroundColor = this.requireBase().background;
    canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);
    try {
      return run();
    } finally {
      canvas.setViewportTransform(vpt);
      canvas.backgroundColor = '';
      this.exporting = false;
      if (active) canvas.setActiveObject(active);
      canvas.requestRenderAll();
    }
  }

  private requireFabric(): FabricModule {
    if (!this.fabric) throw new Error('DrawingCanvas: fabric not loaded yet');
    return this.fabric;
  }

  private requireCanvas(): Canvas {
    if (!this.canvas) throw new Error('DrawingCanvas: canvas not ready');
    return this.canvas;
  }

  private requireBase(): DrawingDocument {
    if (!this.base) throw new Error('DrawingCanvas: no drawing loaded');
    return this.base;
  }
}

/** Polyline points of an arrow from `a` to `b`: shaft plus two head wings. */
function arrowPoints(a: XY, b: XY, strokeWidth: number): XY[] {
  const head = Math.max(12, strokeWidth * 4);
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const wing = (offset: number): XY => ({ x: b.x - head * Math.cos(angle + offset), y: b.y - head * Math.sin(angle + offset) });
  return [a, b, wing(Math.PI / 6), b, wing(-Math.PI / 6)];
}

function imageOriginsOf(imgixBaseUrl: string): string[] {
  const origins = [globalThis.location?.origin].filter((o): o is string => !!o && o !== 'null');
  try {
    origins.push(new URL(imgixBaseUrl).origin);
  } catch {
    /* no imgix configured */
  }
  return origins;
}
