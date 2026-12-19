import { CdkDrag, CdkDragDrop, CdkDropList, type DragRef, type Point } from '@angular/cdk/drag-drop';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { NgTemplateOutlet } from '@angular/common';
import {
  Component, DestroyRef, ElementRef, Injector, TemplateRef, ViewContainerRef, afterNextRender, computed, effect, forwardRef, inject, input, linkedSignal, output, signal, untracked,
} from '@angular/core';
import { ActionSheetController, IonIcon, IonNote } from '@ionic/angular';

import {
  ARTICLE_BLOCK_ICONS, ARTICLE_BLOCKS_MAX, ARTICLE_PROFILE, type ArticleEditorI18n, type ArticlePreviewDevice, BlockViewCache, type BlockPlace, type EditorProfile,
  allowedTypesAt, articleBackground, articleColumnsForm, articleHeaderPlace, blockTypeLabel, canAddBlock, columnsTemplate, drawnBlock, duplicateBlock, findBlock,
  getSectionIntro, joinWithAbove, moveBlockBy, removeBlock, replaceBlock, type MailRegistrationEvent,
} from '@okr/cms-section-util';
import { ENV } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { type ArticleBlock, type ArticleSection, EDITOR_BLOCK_TYPES, type MailBlock, type MailBlockType, isFreeArticle } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { OptionalCardHeader } from '@okr/shared-ui';
import type { RichTextCaret } from '@okr/shared-ui-editor';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { fill, type MailEventLine } from '@okr/shared-util-core';

import { ARTICLE_BLOCK_PADDING, ARTICLE_COLUMNS_STYLES, ARTICLE_LIST_PADDING } from './article-block';
import { ArticleCanvasBlock, ArticleCanvasContext, type CanvasCaret, type CanvasItem, type FrameAction } from './article-canvas-block';
import { canvasSize, classicButtonId, dragPoint, dropChange, isClassicText, isTextual, kindOf, mayEnterList, neighbourId, parentId, type CanvasChange } from './article-canvas.util';
import { ARTICLE_FRAME_STYLES, ArticleFrame } from './article-frame';
import { ArticleHeaderEdit, type ArticleHeaderChange } from './article-header-edit';

export type { CanvasCaret } from './article-canvas-block';
export type { CanvasChange } from './article-canvas.util';

/** What a dragged block of the canvas carries (`cdkDragData`); an entry of the library carries `NewBlockDrag`. */
export interface BlockDrag { id: string; type: MailBlockType; isColumnsChild: boolean }
type DragData = Partial<BlockDrag> & { newType?: MailBlockType };
/** Where a drop list stands (`cdkDropListData`). */
type ListPlace = Omit<BlockPlace, 'index'>;
interface CanvasColumn { index: number; place: ListPlace; items: CanvasItem[] }
/** An item of the top level; columns with what their grid needs. */
type TopItem = CanvasItem & { columns: CanvasColumn[]; template: string; stackReverse: boolean; headerColumn?: number };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const objects = <T>(value: unknown): T[] => (Array.isArray(value) ? value.filter(isObject) as T[] : []);
const EDITED_TEXT = 'okr-rich-text-inline [contenteditable="true"]';
let canvases = 0;

/**
 * The canvas of the article editor (spec 1.175 §7.2, §7.4, §7.5): the article as readers see it, with a frame around every block, texts
 * edited in place, and dragging. It holds no state of the article. With the profile of a mail (1.176 §8) the same blocks in the width of a
 * mail, between the head and the foot of its template, and drawn without what a mail ignores.
 *
 * The contract of the host:
 * - It applies every `change` (blocks and selection) and every `selectBlock` at once, in the handler: the canvas goes on from what it
 *   emitted, and a text being typed must get its own html back with the next rendering.
 * - `caret`: `{ id: change.selectedId, at: change.caret }` for a change that has one; it stays while typing. Undefined on undo, redo and `selectBlock`.
 * - After undo or redo it calls `focusSelected()`.
 * - Any other change of the blocks (an upload that ends, undo) must be rendered before the canvas emits again: until the next rendering
 *   the canvas goes on from the blocks it emitted last, so a second emission in the same frame overwrites such a change.
 *
 * For the editor surface, which only lazily loaded hosts import: in the barrel, but never imported by what readers load.
 */
@Component({
  selector: 'okr-article-canvas',
  standalone: true,
  imports: [ArticleCanvasBlock, ArticleFrame, ArticleHeaderEdit, CdkDrag, CdkDropList, CdkScrollable, IonIcon, IonNote, NgTemplateOutlet, OptionalCardHeader, SvgIconPipe],
  providers: [{ provide: ArticleCanvasContext, useExisting: forwardRef(() => ArticleCanvas) }],
  host: {
    '(keydown)': 'onKeydown($event)',
    '(auxclick)': 'onAuxClick($event)',
    '(dragstart)': 'onNativeDrag($event)',
  },
  styles: [ARTICLE_FRAME_STYLES, ARTICLE_COLUMNS_STYLES, `
    :host { display: block; height: 100%; min-height: 0; }
    .scroller { height: 100%; overflow: auto; background: var(--ion-color-light); }
    /* the buttons of the first block stand in the padding. Not on the scroller: it would shift what is sticky */
    .room { padding: 48px 16px 64px; }
    .scroller.auto .room { padding-inline: 0; }
    /* as wide as the device; a canvas with less room scrolls sideways */
    .page { margin-inline: auto; background: var(--ion-background-color, #fff); color: var(--ion-text-color, #000); }
    /* buttons and frames reach over the edge of the card */
    .page ::ng-deep okr-article-frame > ion-card { overflow: visible; contain: layout style; }

    /* a mail: the card has no padding of its own, so that a block is as wide as in the mail; the look of the card goes on around it */
    .page.mail { background: var(--ion-card-background, var(--ion-item-background, var(--ion-background-color, #fff))); }
    .page.mail .inside { padding: 24px calc(var(--mail-padding) - ${ARTICLE_BLOCK_PADDING}); }
    .page.mail ::ng-deep okr-article-frame > ion-card > ion-card-content { padding: 0; }
    .page.mail .list { padding: 0; }
    /* a mail's empty line has a height (its renderer fills it with a non-breaking space); a browser draws an empty paragraph without */
    .page.mail ::ng-deep p:empty::before { content: "\\00a0"; }
    /* list items stand close together, as the mail renderer writes them (LIST_ITEM_GAP) */
    .page.mail ::ng-deep li > p { margin: 0 0 4px; }
    /* the indents of a mail's text, drawn as classes (mailDrawnHtml; 40px a step up to MAX_DRAWN_INDENT): the sanitizer of the drawing drops the inline margin */
    .page.mail ::ng-deep .rte-indent-1 { margin-left: 40px; } .page.mail ::ng-deep .rte-indent-2 { margin-left: 80px; } .page.mail ::ng-deep .rte-indent-3 { margin-left: 120px; }
    .page.mail ::ng-deep .rte-indent-4 { margin-left: 160px; } .page.mail ::ng-deep .rte-indent-5 { margin-left: 200px; } .page.mail ::ng-deep .rte-indent-6 { margin-left: 240px; }
    .page.mail ::ng-deep .rte-indent-7 { margin-left: 280px; } .page.mail ::ng-deep .rte-indent-8 { margin-left: 320px; } .page.mail ::ng-deep .rte-indent-9 { margin-left: 360px; }
    .page.mail ::ng-deep .rte-indent-10 { margin-left: 400px; } .page.mail ::ng-deep .rte-indent-11 { margin-left: 440px; } .page.mail ::ng-deep .rte-indent-12 { margin-left: 480px; }
    .page.mail ::ng-deep .rte-indent-13 { margin-left: 520px; } .page.mail ::ng-deep .rte-indent-14 { margin-left: 560px; } .page.mail ::ng-deep .rte-indent-15 { margin-left: 600px; }
    .page.mail ::ng-deep .rte-indent-16 { margin-left: 640px; } .page.mail ::ng-deep .rte-indent-17 { margin-left: 680px; } .page.mail ::ng-deep .rte-indent-18 { margin-left: 720px; }
    .page.mail ::ng-deep .rte-indent-19 { margin-left: 760px; } .page.mail ::ng-deep .rte-indent-20 { margin-left: 800px; }
    .page.mail .list ::ng-deep ion-item { --inner-padding-end: 0; }
    .page.mail .list ::ng-deep .callout .tint { padding: 16px; }
    /* with the paddings of two blocks the gutter of 16 px; unequal columns are up to 2 px wider or narrower than in the mail */
    .page.mail .columns.wide { column-gap: 6px; }
    /* a picture that is not as wide as its place stands on the left, as in the mail */
    .page.mail .list ::ng-deep okr-article-block .image-container { justify-content: flex-start; }
    .strip { padding: 12px; background: color-mix(in srgb, var(--ion-text-color, #000) 14%, var(--ion-background-color, #fff)); font-size: 0.8rem; text-align: center; }

    .list { padding: ${ARTICLE_LIST_PADDING}; }
    .list.classic-text { padding: 0; }
    /* the button of a classic article stands under its grid, not in it, and with nothing below it */
    .list:not(.classic-text) ::ng-deep okr-article-block.classic-button { margin: 5px -5px -5px; }
    .list ::ng-deep okr-article-block.classic-button .block { padding-bottom: 0; }
    .empty { padding: 16px; text-align: center; }
    .column.empty-column { display: flex; flex-direction: column; justify-content: center; min-height: 64px; margin: 5px; border: 1px dashed currentColor; border-radius: 8px; }
    .add { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px; }
    .add button { display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: var(--ion-color-primary); color: var(--ion-color-primary-contrast); cursor: pointer; }
    .add button:disabled { opacity: 0.4; cursor: not-allowed; }
    .add button:focus-visible { outline: 2px solid var(--ion-color-primary); outline-offset: 2px; }
  `],
  template: `
    @let t = i18n();
    <div class="scroller" cdkScrollable role="region" [class]="device()" [attr.aria-label]="t.article_editor_canvas_label()">
      <div class="room">
        <div class="page" [class]="device()" [class.mail]="isMail()" [style.width.px]="size().width" [style.max-width.px]="size().maxWidth" [style.--mail-padding]="isMail() ? profile().padding + 'px' : null">
          @if (isMail()) {
            @if (mailTop(); as top) { <ng-container [ngTemplateOutlet]="top" /> } @else { <div class="strip">{{ t.article_editor_mail_head() }}</div> }
          }
          <div class="inside">
            <okr-article-frame [section]="section()" [headerPlace]="headerPlace()" [headerTemplate]="editHeader() && headerPlace() !== 'column' ? headerEdit : undefined">
              <div class="list" cdkDropList [id]="topListId" [class.classic-text]="classicText()" [cdkDropListData]="topPlace" [cdkDropListConnectedTo]="dropLists()"
                [cdkDropListEnterPredicate]="mayEnter" [cdkDropListDisabled]="!dragEnabled() || fixedParts()" [cdkDropListAutoScrollStep]="8" (cdkDropListDropped)="onDrop($event)" (cdkDropListExited)="switching = true" (cdkDropListEntered)="switching = false">
                @for (item of items(); track item.block.id; let last = $last) {
                  @let first = item.block.id === firstDrawnId();
                  <okr-article-canvas-block cdkDrag [item]="item" [addBelow]="!last" [titled]="first && headerPlace() === 'slideshow' && !editHeader()" [classicText]="classicText()" [classicButton]="item.block.id === classicButtonId()"
                    [cdkDragData]="dragData(item, false)" [cdkDragDisabled]="!mayDrag(item)" [cdkDragConstrainPosition]="dragPoint" (cdkDragStarted)="onDragStart()">
                    @if (item.kind === 'columns') {
                      <div class="columns" [class]="columnsForm()" [style.--columns]="item.template">
                        @for (column of item.columns; track column.index) {
                          @let withHeader = first && headerPlace() === 'column' && item.headerColumn === column.index;
                          <div class="column" role="group" [attr.aria-label]="columnLabel(column.index)" [class.empty-column]="column.items.length === 0" [style.--stack-order]="item.stackReverse ? -$index : null"
                            cdkDropList [id]="listId(item.block.id, column.index)" [cdkDropListData]="column.place" [cdkDropListConnectedTo]="dropLists()"
                            [cdkDropListEnterPredicate]="mayEnter" [cdkDropListDisabled]="!dragEnabled()" [cdkDropListAutoScrollStep]="8" (cdkDropListDropped)="onDrop($event)" (cdkDropListExited)="switching = true" (cdkDropListEntered)="switching = false">
                            @if (withHeader) {
                              <div class="header">
                                @if (editHeader()) {
                                  <ng-container [ngTemplateOutlet]="headerEdit" />
                                } @else {
                                  <okr-optional-card-header [intro]="intro().text" [introPosition]="intro().position" [title]="title()" [subTitle]="subTitle()" />
                                }
                              </div>
                            }
                            @for (inner of column.items; track inner.block.id; let firstInner = $first) {
                              <okr-article-canvas-block cdkDrag [class.tools-end]="column.index > 0" [item]="inner" [inColumn]="true" [afterHeader]="withHeader && firstInner"
                                [cdkDragData]="dragData(inner, true)" [cdkDragDisabled]="!mayDrag(inner)" [cdkDragConstrainPosition]="dragPoint" (cdkDragStarted)="onDragStart()" />
                            } @empty {
                              <div class="add">
                                <button type="button" data-canvas-tool [title]="t.article_editor_add_inColumn()" [attr.aria-label]="t.article_editor_add_inColumn()" (click)="addToColumn(column.place)">
                                  <ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />
                                </button>
                              </div>
                            }
                          </div>
                        }
                      </div>
                    }
                  </okr-article-canvas-block>
                } @empty {
                  <div class="empty">{{ t.article_editor_canvas_empty() }}</div>
                }
              </div>
            </okr-article-frame>
          </div>
          @if (isMail()) {
            <ng-container [ngTemplateOutlet]="addAtEnd" />
            @if (mailFoot(); as foot) { <ng-container [ngTemplateOutlet]="foot" /> } @else { <div class="strip">{{ t.article_editor_mail_foot() }}</div> }
          }
        </div>
        @if (!isMail() && !fixedParts()) { <ng-container [ngTemplateOutlet]="addAtEnd" /> }
      </div>
    </div>

    <!-- title, subtitle and intro, typed in place: in the frame, or in the column of the first block when the header stands there -->
    <ng-template #headerEdit>
      @let raw = rawHeader();
      <okr-article-header-edit [title]="raw.title" [subTitle]="raw.subTitle" [intro]="raw.intro.text" [introPosition]="raw.intro.position"
        [titlePlaceholder]="t.article_editor_canvas_titlePlaceholder()" [subTitlePlaceholder]="t.article_editor_canvas_subTitlePlaceholder()"
        [introPlaceholder]="t.article_editor_canvas_introPlaceholder()" [titleOnly]="fixedParts()" (focusin)="onHeaderFocus()" (headerChange)="headerChange.emit($event)" />
    </ng-template>

    <!-- in a mail above the foot of its template -->
    <ng-template #addAtEnd>
      <div class="add">
        <button type="button" data-canvas-tool data-add-end [disabled]="full()" [title]="t.article_editor_add_atEnd()" [attr.aria-label]="t.article_editor_add_atEnd()" (click)="add({ index: blocks().length })">
          <ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />
        </button>
        @if (full()) { <ion-note data-canvas-tool>{{ fullNote() }}</ion-note> }
      </div>
    </ng-template>
  `,
})
export class ArticleCanvas extends ArticleCanvasContext {
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly appStore = inject(AppStore);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;
  private readonly injector = inject(Injector);
  private readonly viewCache = new BlockViewCache((html) => this.replace(html));

  // inputs
  public readonly profile = input<EditorProfile>(ARTICLE_PROFILE);
  /** the article, or the one of a mail (`mailArticle`) */
  public readonly section = input.required<ArticleSection>();
  /** of a mail: the events as of now, per calendar that a block shows */
  public readonly eventLines = input<Record<string, MailEventLine[]>>({});
  /** of a mail: the events that an Anmeldung block can ask about */
  public readonly registrationEvents = input<readonly MailRegistrationEvent[]>([]);
  public readonly selectedId = input<string>();
  /** blocks with a red mark */
  public readonly errorIds = input<string[]>([]);
  /** 'auto' = the real viewport and all the room there is (a phone) */
  public readonly device = input<ArticlePreviewDevice>('desktop');
  /** a mail: the head and the foot of its template, drawn by the composer; without them a strip stands for each */
  public readonly mailTop = input<TemplateRef<unknown>>();
  public readonly mailFoot = input<TemplateRef<unknown>>();
  public readonly dragEnabled = input(true);
  /** where the toolbar of the text being edited is created */
  public readonly toolbarHost = input<ViewContainerRef>();
  /** where the cursor goes in a text; the end for every other one, or where it was clicked */
  public readonly caret = input<CanvasCaret>();
  public readonly i18n = input.required<ArticleEditorI18n>();

  // outputs
  public readonly selectBlock = output<string | undefined>();
  // eslint-disable-next-line @angular-eslint/no-output-native -- no native change event bubbles out of the canvas
  public readonly change = output<CanvasChange<MailBlock>>();
  /** title, subtitle or intro typed in the header (an article only); the host applies it at once */
  public readonly headerChange = output<ArticleHeaderChange>();

  // computed
  /** as `openArticle` keeps them: also what readers skip, so that a change does not drop it; the same array when there is nothing to leave out */
  public readonly blocks = computed((): MailBlock[] => {
    const stored: unknown = this.section().properties?.blocks;
    if (!Array.isArray(stored)) return [];
    return stored.every(isObject) ? stored as unknown as MailBlock[] : objects<MailBlock>(stored);
  });
  protected readonly isMail = computed(() => this.profile().kind === 'mail');
  /** travel journal: the parts are given; nothing is added, moved, copied, deleted, joined or dragged */
  protected readonly fixedParts = computed(() => this.profile().fixedParts);
  protected readonly size = computed(() => canvasSize(this.device(), this.profile()));
  public readonly title = computed(() => this.replace(this.section().title ?? ''));
  public readonly subTitle = computed(() => this.replace(this.section().subTitle ?? ''));
  public readonly captionFallbacks = computed(() => [this.subTitle(), this.title()]);
  protected readonly intro = computed(() => {
    const intro = getSectionIntro(this.section());
    return { ...intro, text: this.replace(intro.text) };
  });
  /** an article: its header is typed in place; a mail has none */
  protected readonly editHeader = computed(() => !this.isMail());
  /** the header as stored, for typing: placeholders such as @APPNAME@ stay as they are */
  protected readonly rawHeader = computed(() => {
    const section = this.section();
    return { title: section.title ?? '', subTitle: section.subTitle ?? '', intro: getSectionIntro(section) };
  });
  protected readonly items = computed(() => this.blocks().map((block) => this.topItem(block)));
  protected readonly headerPlace = computed(() => this.isMail() ? 'card' : articleHeaderPlace(this.blocks() as ArticleBlock[], !!articleBackground(this.section().properties)));
  /** the first block that readers see; it may carry the header */
  protected readonly firstDrawnId = computed(() => this.items().find((item) => item.view)?.block.id);
  protected readonly columnsForm = computed(() => articleColumnsForm(this.device()));
  protected readonly full = computed(() => !canAddBlock(this.blocks()));
  protected readonly fullNote = computed(() => fill(this.i18n().article_editor_library_full(), { max: ARTICLE_BLOCKS_MAX }));
  private readonly free = computed(() => isFreeArticle(this.section()));
  /** a mail is never one of the classic articles */
  protected readonly classicText = computed(() => !this.isMail() && isClassicText(this.blocks(), this.free()));
  protected readonly classicButtonId = computed(() => this.isMail() ? undefined : classicButtonId(this.blocks(), this.free()));
  /** the drop lists, the inner ones first: the CDK takes the first one under the pointer. For the library of the host */
  public readonly dropLists = computed(() => [
    ...this.items().flatMap((item) => item.columns.map((column) => this.listId(item.block.id, column.index))), this.topListId,
  ]);

  /** the cursor of a text that was opened here (clicked, Enter, dropped elsewhere); the one of the host belongs to an earlier opening */
  private readonly opened = signal<CanvasCaret | undefined>(undefined);
  public readonly textCaret = computed(() => this.opened() ?? this.caret());
  /** a text whose frame is selected, not its content (Esc) */
  private readonly framed = linkedSignal<string | undefined, boolean>({
    source: this.selectedId, computation: (id) => id !== undefined && id === this.frameOnly,
  });
  /** the text being edited */
  public readonly editingId = computed(() => {
    const id = this.selectedId();
    if (id === undefined || this.framed()) return undefined;
    const found = findBlock(this.blocks(), id);
    return found && kindOf(found.block, found.place.columnsId !== undefined, this.profile()) === 'block' && isTextual(found.block) ? id : undefined;
  });

  protected readonly topListId = `article-canvas-${++canvases}`;
  protected readonly topPlace: ListPlace = {};
  /** between leaving one list and entering the next, lists are asked whether they can receive, not whether the pointer is over them */
  protected switching = false;

  /** what was emitted since the last rendering: the next action goes on from it */
  private pending: { blocks: MailBlock[]; selectedId?: string } | undefined;
  /** the block whose frame is to be selected next, without editing its text */
  private frameOnly: string | undefined;
  /** the selection as this canvas knows it; another one came from the host */
  private knownSelection: string | undefined;
  /** where the mouse went down */
  private downId: string | undefined;
  /** of a drag: where it began, and the point that counts now */
  private pickedUp: Point | undefined;
  private pointer: Point | undefined;
  /** the types are being offered */
  private adding = false;
  private destroyed = false;

  constructor() {
    super();
    // capture: the block is selected whatever is clicked in it
    const onClick = (event: MouseEvent): void => this.onClick(event);
    const onDown = (event: MouseEvent): void => { this.downId = this.idOf(event.target as Element); };
    this.element.addEventListener('click', onClick, { capture: true });
    this.element.addEventListener('mousedown', onDown, { capture: true });
    // a block selected by the host (panel, undo) comes into sight
    effect(() => {
      const id = this.selectedId();
      untracked(() => this.framed());
      this.frameOnly = undefined;
      if (id === this.knownSelection) return;
      this.knownSelection = id;
      this.opened.set(undefined);
      if (id !== undefined) afterNextRender(() => this.frameOf(id)?.scrollIntoView({ block: 'nearest' }), { injector: this.injector });
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.element.removeEventListener('click', onClick, { capture: true });
      this.element.removeEventListener('mousedown', onDown, { capture: true });
    });
  }

  /** Puts the focus into the selected text, or onto the frame of the selected block (after undo, redo and buttons outside). */
  public focusSelected(): void {
    this.opened.set(undefined);
    afterNextRender(() => {
      const id = this.selectedId();
      if (id !== undefined) this.focusNow(id);
    }, { injector: this.injector });
  }

  // ------------------------------------------------- what the blocks tell ------------------------------------------------

  public act(id: string, action: FrameAction): void {
    if (this.fixedParts()) return;
    const blocks = this.blocksNow();
    switch (action) {
      case 'up': case 'down': return this.move(id, action === 'up' ? -1 : 1, action);
      case 'duplicate': {
        const copy = duplicateBlock(blocks, id, newId, this.profile());
        if (!copy) return;
        this.emit({ blocks: copy.blocks, selectedId: copy.id, copies: copy.copies });
        return this.focusFrame(copy.id);
      }
      case 'delete': return this.remove(id);
      case 'add': {
        const found = findBlock(blocks, id);
        if (found) void this.add({ ...found.place, index: found.place.index + 1 });
      }
    }
  }

  public editText(id: string, html: string): void {
    const blocks = this.withHtml(this.blocksNow(), id, html);
    // the selection as it is: a text may hand over its last words when another block was already clicked
    if (blocks !== this.blocksNow()) this.emit({ blocks, selectedId: this.selectedNow(), tag: `text:${id}` });
  }

  public joinText(id: string, html: string): void {
    if (this.fixedParts()) return;
    const joined = joinWithAbove(this.withHtml(this.blocksNow(), id, html), id);
    if (!joined) return;
    this.emit({
      blocks: joined.blocks, selectedId: joined.id, caret: joined.joined ? { afterHtml: joined.upperHtml } : 'end',
      ...(joined.joined ? { copies: { [id]: joined.id } } : {}),
    });
  }

  public textFailed(id: string): void {
    if (this.selectedNow() !== id) return;
    this.framed.set(true);
    this.focusFrame(id);
  }

  // ------------------------------------------------- mouse and keyboard --------------------------------------------------

  private onClick(event: MouseEvent): void {
    const target = event.target as Element;
    if (target.closest('[data-canvas-tool]')) return;
    if (target.closest('a')) event.preventDefault();
    const id = this.idOf(target);
    // text selected with the mouse beyond its block: the click belongs to what is around both
    if (event.detail > 0 && id !== this.downId) return;
    if (id === undefined) return this.select(undefined);
    if (target.closest('okr-rich-text-inline')) return;
    if (target.closest('button, ion-button')) event.preventDefault();
    this.open(id, clickedCaret(event));
  }

  /** typing in the header: no block is selected, so that the panel shows the article */
  protected onHeaderFocus(): void {
    if (this.selectedNow() !== undefined) this.select(undefined);
  }

  protected onAuxClick(event: MouseEvent): void {
    if ((event.target as Element).closest('a')) event.preventDefault();
  }

  /** pictures and links of the article are not dragged by the browser */
  protected onNativeDrag(event: DragEvent): void {
    if (!(event.target instanceof Element) || !event.target.closest('okr-rich-text-inline')) event.preventDefault();
  }

  protected onKeydown(event: KeyboardEvent): void {
    const target = event.target as Element;
    const id = this.idOf(target);
    if (event.isComposing) return;
    const inText = !!target.closest('okr-rich-text-inline');
    if (event.key === 'Escape') return this.onEscape(event, inText);
    if (id === undefined) return;
    // the keys of a text and of the buttons are theirs
    if (inText || target.closest('[data-canvas-tool]')) return;
    // the arrows and dots of a gallery page through its images, in the editor as for readers
    if (isGalleryControl(target)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      return this.open(id);
    }
    if (target !== this.frameOf(id)) return;
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      this.move(id, event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      this.remove(id);
    }
  }

  /** Text → its frame → the block around it → nothing. With nothing selected the key is the host's. */
  private onEscape(event: KeyboardEvent, inText: boolean): void {
    const selected = this.selectedNow();
    if (selected === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (inText) {
      this.framed.set(true);
      return this.focusFrame(selected);
    }
    const parent = parentId(this.blocksNow(), selected);
    this.select(parent);
    this.focusFrame(parent ?? selected);
  }

  /** Selects the block; a text is edited, with the cursor where it was clicked, else at its end. */
  private open(id: string, at?: RichTextCaret): void {
    if (id !== this.selectedNow()) this.select(id);
    // beside the text that is being edited: the cursor stays
    else if (this.editingId() === id) return this.frameOf(id)?.querySelector<HTMLElement>(EDITED_TEXT)?.focus({ preventScroll: true });
    else this.framed.set(false);
    this.opened.set({ id, at: at ?? 'end' });
    const found = findBlock(this.blocksNow(), id);
    // what was clicked is in sight
    if (found && !isTextual(found.block)) afterNextRender(() => this.frameOf(id)?.focus({ preventScroll: true }), { injector: this.injector });
  }

  // ------------------------------------------------------- actions -------------------------------------------------------

  /** Asks for the type and adds a block. */
  protected async add(place: BlockPlace): Promise<void> {
    // `adding`: a double click
    if (this.fixedParts() || this.adding) return;
    this.adding = true;
    const type = await this.askType(place).finally(() => { this.adding = false; });
    if (!type || this.destroyed) return;
    const change = dropChange(this.blocksNow(), { newType: type }, place, newId, this.profile());
    if (!change?.selectedId) return;
    this.emit(change);
    this.focusFrame(change.selectedId);
  }

  private async askType(place: BlockPlace): Promise<MailBlockType | undefined> {
    const i18n = this.i18n();
    const options = createActionSheetOptions(i18n.article_editor_add_title());
    for (const type of allowedTypesAt(place, this.profile())) {
      options.buttons.push(createActionSheetButton(type, blockTypeLabel(i18n, type, this.profile()), this.imgixBaseUrl, ARTICLE_BLOCK_ICONS[type]));
    }
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    // not before: Ionic gives the focus back to the button, and the new text takes it
    const { data } = await sheet.onDidDismiss<{ action?: string }>();
    return EDITOR_BLOCK_TYPES.find((known) => known === data?.action);
  }

  protected addToColumn(place: ListPlace): void { void this.add({ ...place, index: 0 }); }

  private move(id: string, delta: -1 | 1, button?: 'up' | 'down'): void {
    if (this.fixedParts()) return;
    const blocks = this.blocksNow();
    const next = moveBlockBy(blocks, id, delta);
    if (next === blocks) return;
    const editing = this.editingId() === id;
    this.emit({ blocks: next, selectedId: id }, !editing);
    // moving the element takes the focus from it
    this.focusFrame(id, button);
  }

  private remove(id: string): void {
    if (this.fixedParts()) return;
    const blocks = this.blocksNow();
    const next = removeBlock(blocks, id);
    if (next === blocks) return;
    const neighbour = neighbourId(blocks, id);
    this.emit({ blocks: next });
    if (neighbour !== undefined) this.focusFrame(neighbour);
    else afterNextRender(() => this.element.querySelector<HTMLElement>('[data-add-end]')?.focus(), { injector: this.injector });
  }

  // ------------------------------------------------------- dragging ------------------------------------------------------

  protected listId(columnsId: string, column: number): string { return `${this.topListId}-${columnsId}-${column}`; }
  protected dragData(item: CanvasItem, isColumnsChild: boolean): BlockDrag { return { id: item.block.id, type: item.block.type, isColumnsChild }; }
  /** without a handle the whole block could be dragged */
  protected mayDrag(item: CanvasItem): boolean { return this.dragEnabled() && !this.fixedParts() && this.selectedId() === item.block.id; }

  protected readonly mayEnter = (drag: CdkDrag<DragData>, list: CdkDropList<ListPlace>): boolean => {
    const { newType, type, isColumnsChild } = drag.data;
    const dragged = { type: newType ?? type, isNew: newType !== undefined, isColumnsChild };
    return mayEnterList(dragged, list.data, { full: this.full(), switching: this.switching, isOverOwnColumn: () => this.isOverListOf(drag) }, this.profile());
  };

  private isOverListOf(drag: CdkDrag<DragData>): boolean {
    const over = this.pointer && document.elementFromPoint(this.pointer.x, this.pointer.y);
    return !!over && drag.dropContainer.element.nativeElement.contains(over);
  }

  protected onDragStart(): void {
    this.switching = false;
    this.pickedUp = undefined;
    this.pointer = undefined;
  }

  protected readonly dragPoint = (point: Point, _drag: DragRef, block: DOMRect): Point => {
    this.pickedUp ??= point;
    this.pointer = dragPoint(this.pickedUp, point, block);
    return this.pointer;
  };

  protected onDrop(event: CdkDragDrop<ListPlace, unknown, DragData>): void {
    // let go outside the canvas: nothing
    const { left, right, top, bottom } = this.element.getBoundingClientRect();
    const { x, y } = event.dropPoint;
    if (x < left || x > right || y < top || y > bottom) return this.focusDragged(event.item.data);
    const editing = this.editingId();
    const change = dropChange(this.blocksNow(), event.item.data, { ...event.container.data, index: event.currentIndex }, newId, this.profile());
    if (!change?.selectedId) return this.focusDragged(event.item.data);
    this.emit(change, event.item.data.id !== undefined && editing !== event.item.data.id);
    // in another list the text is drawn, and opened, anew
    if (event.container !== event.previousContainer) this.opened.set({ id: change.selectedId, at: 'end' });
    this.focusFrame(change.selectedId);
  }

  /** dragging takes the focus from a block also when it stays where it was */
  private focusDragged({ id }: DragData): void {
    if (id !== undefined) this.focusFrame(id);
  }

  // -------------------------------------------------------- inside -------------------------------------------------------

  protected columnLabel(index: number): string { return fill(this.i18n().article_editor_canvas_column(), { n: index + 1 }); }

  private topItem(block: MailBlock): TopItem {
    const item = this.item(block, false);
    const none = { ...item, columns: [], template: '', stackReverse: false };
    if (block.type !== 'columns') return none;
    const stored = Array.isArray(block.columns) ? block.columns : [];
    const columns = stored.map((column, index) => ({ column, index })).filter(({ column }) => isObject(column));
    return {
      ...item, noColumns: columns.length === 0,
      columns: columns.map(({ column, index }) => ({ index, place: { columnsId: block.id, column: index }, items: objects<MailBlock>(column.blocks).map((inner) => this.item(inner, true)) })),
      template: columnsTemplate(columns.map(({ column }) => column.size)), stackReverse: this.profile().stackReverse && block.stackReverse === true,
      headerColumn: item.view?.type === 'columns' ? item.view.headerColumn : undefined,
    };
  }

  private item(block: MailBlock, inColumn: boolean): CanvasItem {
    // the cache knows no events: they have no view
    const drawn = drawnBlock(block, this.profile()) as ArticleBlock;
    return { kind: kindOf(block, inColumn, this.profile()), block, view: this.viewCache.view(drawn) };
  }

  /** Placeholders such as @APPNAME@; in a mail what is typed is what arrives. */
  private replace(html: string): string {
    return this.profile().placeholders ? this.appStore.replacePlaceholders(html) : html;
  }

  private blocksNow(): MailBlock[] { return this.pending?.blocks ?? this.blocks(); }
  private selectedNow(): string | undefined { return this.pending ? this.pending.selectedId : this.selectedId(); }

  private withHtml(blocks: MailBlock[], id: string, html: string): MailBlock[] {
    const block = findBlock(blocks, id)?.block;
    return block && isTextual(block) && block.html !== html ? replaceBlock(blocks, { ...block, html }) : blocks;
  }

  private select(id: string | undefined): void {
    if (id === this.selectedNow()) return;
    this.remember({ blocks: this.blocksNow(), selectedId: id });
    this.frameOnly = undefined;
    this.opened.set(undefined);
    this.selectBlock.emit(id);
  }

  /** `asFrame`: a text is not edited by it. */
  private emit(change: CanvasChange<MailBlock>, asFrame = false): void {
    this.remember(change);
    this.frameOnly = asFrame ? change.selectedId : undefined;
    if (change.caret) this.opened.set(undefined);
    this.change.emit(change);
  }

  private remember(pending: { blocks: MailBlock[]; selectedId?: string }): void {
    if (!this.pending) afterNextRender(() => { this.pending = undefined; }, { injector: this.injector });
    this.pending = { blocks: pending.blocks, selectedId: pending.selectedId };
    this.knownSelection = pending.selectedId;
  }

  private idOf(target: Element): string | undefined {
    return target.closest<HTMLElement>('[data-block-id]')?.dataset['blockId'];
  }

  private frameOf(id: string): HTMLElement | undefined {
    return this.element.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`) ?? undefined;
  }

  /** After the next rendering: a button of the frame when it is given and usable, else the text being edited, else the frame. */
  private focusFrame(id: string, button?: 'up' | 'down'): void {
    afterNextRender(() => this.focusNow(id, button), { injector: this.injector });
  }

  private focusNow(id: string, button?: 'up' | 'down'): void {
    const frame = this.frameOf(id);
    const action = button && frame?.querySelector<HTMLButtonElement>(`:scope > .rail [data-action="${button}"]:not(:disabled)`);
    const editing = !action && this.editingId() === id;
    // a text that is still loading takes the focus by itself
    const text = editing ? frame?.querySelector<HTMLElement>(EDITED_TEXT) : undefined;
    if (editing && !text) return;
    (action ?? text ?? frame)?.focus({ preventScroll: true });
    frame?.scrollIntoView({ block: 'nearest' });
  }
}

/** Where in a drawn text was clicked, as the html above that point; a click by the keyboard has no place. */
function clickedCaret(event: MouseEvent): RichTextCaret | undefined {
  const text = (event.target as Element).closest('okr-article-block .html');
  if (!text || event.detail === 0) return undefined;
  const at = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  const range = document.createRange();
  range.selectNodeContents(text);
  const end = at ? undefined : document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = at?.offsetNode ?? end?.startContainer;
  if (!node || !text.contains(node)) return undefined;
  range.setEnd(node, at?.offset ?? end?.startOffset ?? 0);
  const above = document.createElement('div');
  above.append(range.cloneContents());
  return { afterHtml: above.innerHTML };
}

function newId(): string { return crypto.randomUUID(); }

/** An arrow or dot of a carousel or slideshow: it keeps its own click and keys on the canvas. */
function isGalleryControl(target: Element): boolean {
  return !!target.closest('okr-article-carousel, okr-article-slideshow') && !!target.closest('button, ion-button');
}
