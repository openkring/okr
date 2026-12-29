import {
  afterNextRender, ApplicationRef, Component, computed, DestroyRef, effect, ElementRef, inject, input, model, output, signal, untracked, viewChild, viewChildren,
} from '@angular/core';
import { IonButton, IonIcon } from '@ionic/angular';

import { LONG_NAME_LENGTH } from '@okr/shared-constants';
import { MindmapNode } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { getSafeLinkUrl } from '@okr/shared-util-core';

import {
  branchColor, descendantKeys, dropTargetAt, layoutMindmap, MindmapDropTarget, MindmapI18n, mindmapKeyAction, neighbourKey, NodeSize, PlacedNode, textColorOn,
} from '@okr/instruments-mindmap-util';

/** What the user wants to do with the selected topic; the page carries it out. */
export type MindmapCommand = 'addChild' | 'addSibling' | 'toggle' | 'delete' | 'undo' | 'redo' | 'options';

export interface MindmapMove {
  key: string;
  parentKey: string;
  index: number; // among the subtopics of the new parent, counted without the moved topic
}

export interface MindmapRename {
  key: string;
  name: string;
}

interface Point { x: number; y: number; }

/** One finger or the mouse is down: it moves a topic, or the whole map when `key` is empty. */
interface Press { pointerId: number; key: string; start: Point; pan: Point; isMoving: boolean; }

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const FIT_MARGIN = 32;
const REVEAL_MARGIN = 24;
const ACTIONS_HEIGHT = 42;
const ACTIONS_WIDTH = 88; // the two buttons of the selected topic with their gap
const DRAG_THRESHOLD = 5; // px of travel before a press counts as a drag
const DOUBLE_TAP_MS = 350; // dblclick is unreliable on touch

/**
 * Draws a mindmap and turns mouse, touch and keys into intents. A **dumb** component: it owns the view (pan, zoom, the
 * running drag, the open name field), the parent owns the topics. HTML boxes over one SVG with the lines; the positions
 * come from `layoutMindmap`, fed with the sizes the browser measures.
 */
@Component({
  selector: 'okr-mindmap-canvas',
  standalone: true,
  imports: [SvgIconPipe, IonButton, IonIcon],
  styles: [`
    :host { display: block; width: 100%; height: 100%; }
    .surface {
      position: relative; width: 100%; height: 100%; overflow: hidden; overflow: clip; outline: none; touch-action: none; cursor: grab;
      background: var(--ion-background-color, #fff); color: var(--ion-text-color, #000); user-select: none; -webkit-user-select: none;
    }
    .viewport { position: absolute; top: 0; left: 0; width: 0; height: 0; transform-origin: 0 0; }
    .edges { position: absolute; top: 0; left: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
    .edges path { fill: none; stroke-linecap: round; }
    .topic {
      position: absolute; box-sizing: border-box; width: max-content; min-width: 48px; max-width: 240px; min-height: 28px; padding: 4px 6px;
      font-size: 14px; line-height: 1.3; cursor: pointer;
    }
    .topic.box { padding: 6px 12px; border: 2px solid var(--branch); border-radius: 10px; }
    .topic.center { max-width: 300px; padding: 12px 20px; border-radius: 16px; background: var(--ion-background-color, #fff); font-size: 18px; font-weight: 600; text-align: center; }
    /* opacity, not visibility: a new topic gets the focus for its name before it is measured */
    .topic.unmeasured { opacity: 0; }
    .topic.selected { z-index: 2; border-radius: 10px; outline: 2px solid var(--ion-color-primary); outline-offset: 2px; }
    .topic.dragging { z-index: 3; opacity: .6; pointer-events: none; }
    .topic.drop-inside { outline: 3px solid var(--ion-color-success); outline-offset: 2px; border-radius: 10px; }
    .topic.drop-before::before, .topic.drop-after::before { content: ''; position: absolute; left: 0; right: 0; height: 4px; border-radius: 2px; background: var(--ion-color-success); }
    .topic.drop-before::before { top: -7px; }
    .topic.drop-after::before { bottom: -7px; }
    .name { white-space: pre-wrap; overflow-wrap: anywhere; }
    .name.unnamed { opacity: .55; font-style: italic; }
    .name.editing { visibility: hidden; }
    .rename {
      position: absolute; inset: 0; box-sizing: border-box; width: 100%; height: 100%; margin: 0; padding: inherit; border: 0; outline: none; resize: none; overflow: hidden;
      background: transparent; color: inherit; font: inherit; text-align: inherit; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text;
    }
    .mark { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; margin: -3px -2px -3px 2px; padding: 0; border: 0; background: none; color: inherit; vertical-align: middle; cursor: pointer; }
    .mark ion-icon { font-size: 15px; }
    .fold {
      position: absolute; top: 50%; display: flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 4px; border: 0; border-radius: 9px;
      transform: translateY(-50%); background: var(--branch); color: #fff; font-size: 11px; font-weight: 600; line-height: 1; cursor: pointer;
    }
    /* a topic without colour stands on its line, and so does its handle */
    .topic:not(.box) > .fold { top: 100%; }
    /* larger than it looks, for a finger */
    .fold::after { content: ''; position: absolute; inset: -11px; }
    .fold.right { left: calc(100% + 4px); }
    .fold.left { right: calc(100% + 4px); }
    .fold ion-icon { font-size: 12px; }
    .topic-actions { position: absolute; display: flex; gap: 6px; }
    .topic-actions.above { bottom: calc(100% + 6px); left: 50%; translate: -50% 0; transform-origin: 50% 100%; }
    /* the space beside a topic without subtopics is free, above it stands its sibling */
    .topic-actions.right { top: 50%; left: calc(100% + 10px); translate: 0 -50%; transform-origin: 0 50%; }
    .topic-actions.left { top: 50%; right: calc(100% + 10px); translate: 0 -50%; transform-origin: 100% 50%; }
    .topic-actions button {
      display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 18px; cursor: pointer;
      background: var(--ion-color-primary); color: var(--ion-color-primary-contrast); box-shadow: 0 1px 4px rgba(0, 0, 0, .25);
    }
    .topic-actions ion-icon { font-size: 18px; }
    .controls { position: absolute; bottom: 12px; display: flex; gap: 6px; cursor: default; }
    .controls.edit { left: 12px; flex-wrap: wrap; max-width: calc(100% - 84px); }
    .controls.view { right: 12px; flex-direction: column; }
    .controls ion-button { --padding-start: 6px; --padding-end: 6px; margin: 0; }
  `],
  template: `
    <div class="surface" #surface tabindex="0" role="tree" [attr.aria-label]="i18n().map_label()" [attr.aria-activedescendant]="selectedKey() ? domId(selectedKey()) : null"
         (pointerdown)="onPointerDown($event)"
         (pointermove)="onPointerMove($event)"
         (pointerup)="onPointerUp($event)"
         (pointercancel)="onPointerCancel($event)"
         (click)="onClick($event)"
         (wheel)="onWheel($event)"
         (keydown)="onKeyDown($event)">

      <div class="viewport" role="presentation" [style.transform]="transform()">
        <svg class="edges" aria-hidden="true">
          @for (edge of layout().edges; track edge.key) {
            @if (!draggedKeys().has(edge.key)) {
              <path [attr.d]="edge.path" [attr.stroke]="lineColor(edge.branch)" [attr.stroke-width]="edge.width" />
            }
          }
        </svg>

        @for (place of layout().nodes; track place.key) {
          @let isSelected = place.key === selectedKey();
          @let isEditing = place.key === editingKey();
          @let link = linkOf(place.node);
          @let drop = dropTarget();
          <div #topic class="topic" role="treeitem" [id]="domId(place.key)" [attr.data-key]="place.key"
               [attr.aria-level]="place.depth + 1" [attr.aria-selected]="isSelected" [attr.aria-expanded]="place.childCount > 0 ? !place.node.collapsed : null"
               [class.center]="place.depth === 0"
               [class.box]="place.depth === 0 || !!place.node.color"
               [class.selected]="isSelected"
               [class.unmeasured]="!sizes().has(place.key)"
               [class.dragging]="draggedKeys().has(place.key)"
               [class.drop-inside]="drop?.overKey === place.key && drop?.place === 'inside'"
               [class.drop-before]="drop?.overKey === place.key && drop?.place === 'before'"
               [class.drop-after]="drop?.overKey === place.key && drop?.place === 'after'"
               [style.left.px]="place.x" [style.top.px]="place.y"
               [style.translate]="draggedKeys().has(place.key) ? dragTranslate() : null"
               [style.--branch]="lineColor(place.branch)"
               [style.background-color]="place.node.color || null"
               [style.color]="place.node.color ? textColor(place.node.color) : null">
            @if (isEditing) {
              <!-- the hidden text gives the box the size of what is typed -->
              <span class="name editing" aria-hidden="true">{{ draft() }}&#8203;</span>
              <textarea #rename class="rename" rows="1" [value]="draft()" [maxLength]="nameLength" [attr.aria-label]="i18n().nodeName_label()"
                (input)="draft.set(rename.value)" (keydown)="onRenameKeyDown($event)" (blur)="commitRename()"
                (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()"></textarea>
            } @else if (place.node.name) {
              <span class="name">{{ place.node.name }}</span>
            } @else {
              <span class="name unnamed">{{ i18n().unnamed() }}</span>
            }
            @if (!isEditing && link) {
              <!-- stops the press: a tap on the link neither selects nor drags the topic -->
              <a class="mark" [href]="link" target="_blank" rel="noopener noreferrer" tabindex="-1" [title]="i18n().openLink()" [attr.aria-label]="i18n().openLink()"
                (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()">
                <ion-icon src="{{ 'link' | svgIcon }}" aria-hidden="true" />
              </a>
            }
            @if (!isEditing && place.node.note) {
              <button type="button" class="mark" tabindex="-1" [title]="i18n().openNote()" [attr.aria-label]="i18n().openNote()"
                (pointerdown)="$event.stopPropagation()" (click)="onTopicButton($event, place.key, 'options')">
                <ion-icon src="{{ 'text' | svgIcon }}" aria-hidden="true" />
              </button>
            }
            @if (place.childCount > 0 && place.depth > 0) {
              <button type="button" class="fold" tabindex="-1" [class.left]="place.side === 'left'" [class.right]="place.side === 'right'"
                [title]="place.node.collapsed ? i18n().unfold() : i18n().fold()" [attr.aria-label]="place.node.collapsed ? i18n().unfold() : i18n().fold()"
                (pointerdown)="$event.stopPropagation()" (click)="onTopicButton($event, place.key, 'toggle')">
                @if (place.node.collapsed) { {{ place.hidden }} } @else { <ion-icon src="{{ 'remove' | svgIcon }}" aria-hidden="true" /> }
              </button>
            }
            @if (isSelected && !isEditing && !readOnly() && draggedKeys().size === 0) {
              <!-- the buttons keep their size, however small the map is shown -->
              <div class="topic-actions {{ actionsPlace(place) }}" [style.transform]="actionsTransform()" (pointerdown)="$event.stopPropagation()">
                <button type="button" tabindex="-1" [title]="i18n().addChild()" [attr.aria-label]="i18n().addChild()" (click)="onTopicButton($event, place.key, 'addChild')">
                  <ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />
                </button>
                <button type="button" tabindex="-1" [title]="i18n().options()" [attr.aria-label]="i18n().options()" aria-keyshortcuts="Control+Enter" (click)="onTopicButton($event, place.key, 'options')">
                  <ion-icon src="{{ 'ellipsis-vertical' | svgIcon }}" aria-hidden="true" />
                </button>
              </div>
            }
          </div>
        }
      </div>

      <!-- the button bars stop press and click: neither may pan the map or drop the selection -->
      @if (!readOnly()) {
        <div class="controls edit" role="toolbar" (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()">
          <ion-button size="small" [disabled]="!selectedKey()" (click)="run('addChild')" [title]="i18n().addChild()" [attr.aria-label]="i18n().addChild()">
            <ion-icon slot="icon-only" src="{{ 'branch' | svgIcon }}" />
          </ion-button>
          <ion-button size="small" [disabled]="!canChangeSelected()" (click)="run('addSibling')" [title]="i18n().addSibling()" [attr.aria-label]="i18n().addSibling()">
            <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
          </ion-button>
          <ion-button size="small" color="light" [disabled]="!canChangeSelected()" (click)="run('delete')" [title]="i18n().deleteNode()" [attr.aria-label]="i18n().deleteNode()">
            <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
          </ion-button>
          <ion-button size="small" color="light" [disabled]="!canUndo()" (click)="run('undo')" [title]="i18n().undo()" [attr.aria-label]="i18n().undo()">
            <ion-icon slot="icon-only" src="{{ 'undo' | svgIcon }}" />
          </ion-button>
          <ion-button size="small" color="light" [disabled]="!canRedo()" (click)="run('redo')" [title]="i18n().redo()" [attr.aria-label]="i18n().redo()">
            <ion-icon slot="icon-only" src="{{ 'redo' | svgIcon }}" />
          </ion-button>
        </div>
      }
      <div class="controls view" role="toolbar" (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()">
        <ion-button size="small" color="light" (click)="zoomByStep(1.2)" [title]="i18n().zoomIn()" [attr.aria-label]="i18n().zoomIn()">
          <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
        </ion-button>
        <ion-button size="small" color="light" (click)="zoomByStep(1 / 1.2)" [title]="i18n().zoomOut()" [attr.aria-label]="i18n().zoomOut()">
          <ion-icon slot="icon-only" src="{{ 'remove' | svgIcon }}" />
        </ion-button>
        <ion-button size="small" color="light" (click)="fit()" [title]="i18n().fit()" [attr.aria-label]="i18n().fit()">
          <ion-icon slot="icon-only" src="{{ 'scan' | svgIcon }}" />
        </ion-button>
      </div>
    </div>
  `,
})
export class MindmapCanvas {
  private readonly appRef = inject(ApplicationRef);

  /** the topics, a proper tree (`normalizeNodes`) */
  public readonly nodes = input.required<readonly MindmapNode[]>();
  public readonly i18n = input.required<MindmapI18n>();
  public readonly readOnly = input(false);
  public readonly canUndo = input(false);
  public readonly canRedo = input(false);
  public readonly selectedKey = model('');

  /** acts on the selected topic (undo and redo on the map) */
  public readonly requested = output<MindmapCommand>();
  public readonly renamed = output<MindmapRename>();
  public readonly moved = output<MindmapMove>();

  private readonly surface = viewChild.required<ElementRef<HTMLElement>>('surface');
  private readonly topics = viewChildren<ElementRef<HTMLElement>>('topic');
  private readonly renameField = viewChild<ElementRef<HTMLTextAreaElement>>('rename');

  protected readonly nameLength = LONG_NAME_LENGTH;

  /** the size of each topic as the browser draws it */
  protected readonly sizes = signal<ReadonlyMap<string, NodeSize>>(new Map());
  protected readonly layout = computed(() => layoutMindmap(this.nodes(), this.sizes()));

  // the view
  private readonly surfaceSize = signal<NodeSize>({ w: 0, h: 0 });
  private readonly zoom = signal(1);
  private readonly pan = signal<Point>({ x: 0, y: 0 });
  protected readonly transform = computed(() => `translate(${this.pan().x}px, ${this.pan().y}px) scale(${this.zoom()})`);
  protected readonly actionsTransform = computed(() => `scale(${1 / this.zoom()})`);
  private isFitted = false;

  // renaming
  protected readonly editingKey = signal('');
  protected readonly draft = signal('');
  private nameBefore = '';

  // pointers
  private readonly pointers = new Map<number, Point>();
  private press: Press | undefined;
  private suppressNextClick = false;
  private lastTap = { key: '', at: 0 };
  protected readonly draggedKeys = signal<ReadonlySet<string>>(new Set());
  private readonly dragOffset = signal<Point>({ x: 0, y: 0 });
  protected readonly dragTranslate = computed(() => `${this.dragOffset().x}px ${this.dragOffset().y}px`);
  protected readonly dropTarget = signal<MindmapDropTarget | undefined>(undefined);

  private readonly selectedPlace = computed(() => this.layout().nodes.find(place => place.key === this.selectedKey()),
    { equal: (a, b) => a?.key === b?.key && a?.x === b?.x && a?.y === b?.y && a?.w === b?.w && a?.h === b?.h });
  /** the central topic has no siblings and cannot be deleted */
  protected readonly canChangeSelected = computed(() => (this.selectedPlace()?.depth ?? 0) > 0);

  constructor() {
    if (typeof ResizeObserver !== 'undefined') this.observeSizes(inject(DestroyRef));

    // the first view shows the whole map
    effect(() => {
      const { w, h } = this.surfaceSize();
      const sizes = this.sizes();
      const places = this.layout().nodes;
      if (this.isFitted || w === 0 || h === 0 || places.length === 0 || places.some(place => !sizes.has(place.key))) return;
      this.isFitted = true;
      untracked(() => this.fit());
    });

    // a topic that is selected, new or growing stays in view
    effect(() => {
      const place = this.selectedPlace();
      if (place && this.isFitted) untracked(() => this.reveal(place));
    });
  }

  private observeSizes(destroyRef: DestroyRef): void {
    const topicObserver = new ResizeObserver(entries => {
      let next: Map<string, NodeSize> | undefined;
      for (const { target } of entries) {
        const { offsetWidth: w, offsetHeight: h, dataset } = target as HTMLElement;
        const key = dataset['key'];
        // a page in the background measures 0: keep the last size
        if (!key || w === 0 || h === 0) continue;
        const known = this.sizes().get(key);
        if (known?.w === w && known.h === h) continue;
        next ??= new Map(this.sizes());
        next.set(key, { w, h });
      }
      if (next) this.sizes.set(next);
    });
    let observed = new Set<HTMLElement>();
    effect(() => {
      const elements = new Set(this.topics().map(topic => topic.nativeElement));
      for (const element of observed) if (!elements.has(element)) topicObserver.unobserve(element);
      for (const element of elements) if (!observed.has(element)) topicObserver.observe(element, { box: 'border-box' });
      observed = elements;
    });

    const surfaceObserver = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      if (w === 0 || h === 0) return;
      const old = this.surfaceSize();
      // what was in the middle stays there, also when the device is turned
      if (this.isFitted) this.pan.update(pan => ({ x: pan.x + (w - old.w) / 2, y: pan.y + (h - old.h) / 2 }));
      this.surfaceSize.set({ w, h });
    });
    afterNextRender(() => surfaceObserver.observe(this.surface().nativeElement));

    destroyRef.onDestroy(() => {
      topicObserver.disconnect();
      surfaceObserver.disconnect();
    });
  }

  /*-------------------------- display --------------------------------*/

  protected actionsPlace(place: PlacedNode): 'above' | 'left' | 'right' {
    if (place.childCount > 0) return 'above';
    return place.side === 'left' ? 'left' : 'right';
  }

  protected domId(key: string): string {
    return `mindmap-topic-${key}`;
  }

  protected lineColor(branch: number): string {
    return branchColor(branch);
  }

  protected textColor(fill: string): string {
    return textColorOn(fill);
  }

  protected linkOf(node: MindmapNode): string {
    return getSafeLinkUrl(node.url) ?? '';
  }

  /*-------------------------- commands --------------------------------*/

  protected run(command: MindmapCommand): void {
    this.commitRename();
    this.requested.emit(command);
  }

  protected onTopicButton(event: MouseEvent, key: string, command: MindmapCommand): void {
    event.stopPropagation();
    this.selectedKey.set(key);
    this.run(command);
  }

  /** Give the map the keyboard back, e.g. after a dialog. */
  public focus(): void {
    this.surface().nativeElement.focus({ preventScroll: true });
  }

  protected onKeyDown(event: KeyboardEvent): void {
    if (event.target !== event.currentTarget) return; // a button or the name field has the focus
    const action = mindmapKeyAction(event);
    if (!action) return;
    const isReading = action.type === 'move' || action.type === 'toggle' || action.type === 'addSibling' || action.type === 'options' || action.type === 'deselect';
    if (this.readOnly() && !isReading) return;
    // without a topic most keys do nothing here, and Tab moves on to the buttons
    if (!this.selectedKey() && action.type !== 'move' && action.type !== 'undo' && action.type !== 'redo') return;
    event.preventDefault();
    if (action.type === 'move') {
      const start = this.selectedKey() || this.layout().nodes[0]?.key;
      const next = this.selectedKey() ? neighbourKey(this.layout(), start, action.direction) : start;
      if (next) this.selectedKey.set(next);
      return;
    }
    if (action.type === 'undo' || action.type === 'redo') {
      this.requested.emit(action.type);
      return;
    }
    if (action.type === 'deselect') this.selectedKey.set('');
    else if (action.type === 'rename') this.startRename(this.selectedKey(), action.text);
    else this.requested.emit(this.readOnly() && action.type === 'addSibling' ? 'options' : action.type); // Enter: a reader opens the topic
  }

  /*-------------------------- renaming --------------------------------*/

  /**
   * Opens the name field of a topic, `text` replaces its name. Renders at once: the field must get the focus within the
   * tap or key press, or a phone shows no keyboard.
   */
  public startRename(key: string, text?: string): void {
    if (this.readOnly()) return;
    this.commitRename();
    this.appRef.tick(); // a topic added just now is not in `nodes` yet
    const node = this.nodes().find(candidate => candidate.key === key);
    if (!node) return;
    this.nameBefore = node.name;
    this.draft.set(text ?? node.name);
    this.editingKey.set(key);
    this.appRef.tick();
    const field = this.renameField()?.nativeElement;
    field?.focus({ preventScroll: true });
    if (text === undefined) field?.select();
    else field?.setSelectionRange(text.length, text.length);
  }

  protected onRenameKeyDown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.editingKey.set('');
      this.focus();
    } else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault();
      this.commitRename();
      this.focus();
      if (event.key === 'Tab') this.requested.emit('addChild');
    }
  }

  /** Takes over the name in the open field, if it was changed. Call it before the map is left. */
  public commitRename(): void {
    const key = this.editingKey();
    if (!key) return;
    this.editingKey.set(''); // first: removing the field fires its blur
    const name = this.draft().replace(/\s+/g, ' ').trim();
    // compared with the name at the start: somebody else may have renamed the topic since
    if (name !== this.nameBefore) this.renamed.emit({ key, name });
  }

  /*-------------------------- pointers --------------------------------*/

  private pointOf(event: MouseEvent): Point {
    const rect = this.surface().nativeElement.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private keyAt(event: Event): string {
    return (event.target as HTMLElement).closest<HTMLElement>('.topic')?.dataset['key'] ?? '';
  }

  protected onPointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    this.suppressNextClick = false; // an earlier drag whose click never came is over
    const start = this.pointOf(event);
    this.pointers.set(event.pointerId, start);
    if (this.pointers.size > 1) { // a second finger: from here on it is zooming
      this.endDrag();
      this.press = undefined;
      this.suppressNextClick = true;
      return;
    }
    const key = this.keyAt(event);
    const place = this.layout().nodes.find(candidate => candidate.key === key);
    // a finger moves the map, also when it lands on a topic; only the selected one can be dragged
    const isDraggable = !!place && place.depth > 0 && !this.readOnly() && (event.pointerType === 'mouse' || key === this.selectedKey());
    this.press = { pointerId: event.pointerId, key: isDraggable ? key : '', start, pan: this.pan(), isMoving: false };
  }

  protected onPointerMove(event: PointerEvent): void {
    const last = this.pointers.get(event.pointerId);
    if (!last) return;
    const point = this.pointOf(event);
    if (this.pointers.size === 2) this.pinch(event.pointerId, last, point);
    this.pointers.set(event.pointerId, point);

    const press = this.press;
    if (press?.pointerId !== event.pointerId) return;
    const dx = point.x - press.start.x;
    const dy = point.y - press.start.y;
    if (!press.isMoving) {
      if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
      press.isMoving = true;
      this.commitRename();
      // not earlier: a captured pointer would take the click away from the topic
      this.surface().nativeElement.setPointerCapture?.(event.pointerId);
      if (press.key) this.draggedKeys.set(descendantKeys(this.nodes(), press.key).add(press.key));
    }
    if (!press.key) {
      this.pan.set({ x: press.pan.x + dx, y: press.pan.y + dy });
      return;
    }
    this.dragOffset.set({ x: dx / this.zoom(), y: dy / this.zoom() });
    const spot = this.toMap(point);
    this.dropTarget.set(dropTargetAt(this.layout(), press.key, spot.x, spot.y));
  }

  protected onPointerUp(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    const press = this.press;
    if (press?.pointerId !== event.pointerId) return;
    const target = this.dropTarget();
    if (press.isMoving) this.suppressNextClick = true; // the click that follows ends the drag, it is no tap
    if (press.key && target) this.moved.emit({ key: press.key, parentKey: target.parentKey, index: target.index });
    this.endDrag();
    this.press = undefined;
  }

  protected onPointerCancel(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    this.endDrag();
    this.press = undefined;
  }

  private endDrag(): void {
    if (this.draggedKeys().size === 0) return;
    this.draggedKeys.set(new Set());
    this.dropTarget.set(undefined);
    this.dragOffset.set({ x: 0, y: 0 });
  }

  protected onClick(event: MouseEvent): void {
    if (this.suppressNextClick) {
      this.suppressNextClick = false;
      return;
    }
    const key = this.keyAt(event);
    this.selectedKey.set(key);
    if (!key) return;
    const now = Date.now();
    const isDoubleTap = this.lastTap.key === key && now - this.lastTap.at <= DOUBLE_TAP_MS;
    this.lastTap = isDoubleTap ? { key: '', at: 0 } : { key, at: now };
    if (!isDoubleTap) return;
    if (this.readOnly()) this.requested.emit('options');
    else this.startRename(key);
  }

  /*-------------------------- pan and zoom --------------------------------*/

  private toMap(point: Point): Point {
    return { x: (point.x - this.pan().x) / this.zoom(), y: (point.y - this.pan().y) / this.zoom() };
  }

  /** Two fingers: the map follows their middle and zooms with their distance. */
  private pinch(pointerId: number, from: Point, to: Point): void {
    const other = [...this.pointers].find(([id]) => id !== pointerId)?.[1];
    if (!other) return;
    this.pan.update(pan => ({ x: pan.x + (to.x - from.x) / 2, y: pan.y + (to.y - from.y) / 2 }));
    const before = Math.hypot(from.x - other.x, from.y - other.y);
    const after = Math.hypot(to.x - other.x, to.y - other.y);
    if (before > 0 && after > 0) this.zoomAround(after / before, { x: (to.x + other.x) / 2, y: (to.y + other.y) / 2 });
  }

  protected onWheel(event: WheelEvent): void {
    event.preventDefault();
    const pixels = event.deltaMode === 0 ? event.deltaY : event.deltaY * 30; // some mice report lines
    const speed = event.ctrlKey ? 0.01 : 0.002; // a trackpad pinch arrives as a wheel event with Ctrl and small steps
    this.zoomAround(Math.exp(-Math.max(-100, Math.min(100, pixels)) * speed), this.pointOf(event));
  }

  protected zoomByStep(factor: number): void {
    const { w, h } = this.surfaceSize();
    this.zoomAround(factor, { x: w / 2, y: h / 2 });
  }

  /** Zoom so that the given point of the window stays where it is. */
  private zoomAround(factor: number, point: Point): void {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom() * factor));
    const ratio = zoom / this.zoom();
    this.pan.update(pan => ({ x: point.x - (point.x - pan.x) * ratio, y: point.y - (point.y - pan.y) * ratio }));
    this.zoom.set(zoom);
  }

  /** Show the whole map, never larger than its natural size. */
  protected fit(): void {
    const { w, h } = this.surfaceSize();
    const { bounds } = this.layout();
    if (w === 0 || h === 0 || bounds.w === 0) return;
    const wanted = Math.min(1, (w - 2 * FIT_MARGIN) / bounds.w, (h - 2 * FIT_MARGIN) / bounds.h);
    const zoom = Math.max(MIN_ZOOM, wanted);
    this.zoom.set(zoom);
    this.pan.set({ x: w / 2 - (bounds.x + bounds.w / 2) * zoom, y: h / 2 - (bounds.y + bounds.h / 2) * zoom });
  }

  /** Move the map just enough that the topic is in view. */
  private reveal(place: PlacedNode): void {
    const { w, h } = this.surfaceSize();
    const zoom = this.zoom();
    // the buttons beside the topic belong to it
    const beside = this.readOnly() ? 'above' : this.actionsPlace(place);
    const shift = (start: number, size: number, room: number): number => {
      const margin = Math.max(0, Math.min(REVEAL_MARGIN, (room - size) / 2));
      if (start < margin) return margin - start;
      return start + size > room - margin ? Math.max(margin - start, room - margin - start - size) : 0;
    };
    const { x, y } = this.pan();
    const dx = shift(x + place.x * zoom - (beside === 'left' ? ACTIONS_WIDTH : 0), place.w * zoom + (beside === 'above' ? 0 : ACTIONS_WIDTH), w);
    const dy = shift(y + place.y * zoom - (beside === 'above' ? ACTIONS_HEIGHT : 0), place.h * zoom + (beside === 'above' ? ACTIONS_HEIGHT : 0), h);
    if (dx !== 0 || dy !== 0) this.pan.set({ x: x + dx, y: y + dy });
  }
}
