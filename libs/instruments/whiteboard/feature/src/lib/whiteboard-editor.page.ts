import { ChangeDetectionStrategy, Component, computed, effect, inject, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { IonBackButton, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonTitle, IonToolbar } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';

import { DRAWING_UI_I18N_KEYS, DrawingUiI18n } from '@okr/instruments-vectordraw-ui';
import { WhiteboardCanvas, WhiteboardItemAdd, WhiteboardItemMove, WhiteboardItemResize } from '@okr/instruments-whiteboard-ui';
import { getTemplateTextKeys } from '@okr/instruments-whiteboard-util';
import type { WhiteboardItem } from '@okr/shared-models';

import { WhiteboardStore } from './whiteboard.store';

/**
 * Full-page canvas editor for one whiteboard. Reads `:whiteboardKey` from the route, streams the
 * board live from the store and hosts the dumb `WhiteboardCanvas`, translating its intents into
 * store writes: a move → `moveItem` (single position write on pointerup), a drag on the corner handle → `resizeItem`, a tap → `editItem`
 * (per-item modal), the add buttons → `addItem` («Zeichnung einfügen» opens the drawing picker), a double-tap on a
 * drawing → `openDrawing` (drawing editor page). Store is component-provided (DI contract).
 */
@Component({
  selector: 'okr-whiteboard-editor-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [WhiteboardStore],
  imports: [
    SvgIconPipe, WhiteboardCanvas,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonButton, IonIcon, IonTitle, IonContent,
  ],
  styles: [`
    .stage { position: absolute; inset: 0; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start">
          <ion-back-button defaultHref="/whiteboard/all/whiteboard-context" />
        </ion-buttons>
        <ion-title>{{ board()?.name || store.i18n.whiteboard() }}</ion-title>
        @if (board(); as b) {
          <ion-buttons slot="end">
            <ion-button (click)="canvas()?.resetView()" [title]="store.i18n.zoomReset()" [attr.aria-label]="store.i18n.zoomReset()">
              <ion-icon slot="icon-only" src="{{ 'center' | svgIcon }}" />
            </ion-button>
            @if (hasTemplateInfo()) {
              <ion-button (click)="store.showTemplateInfo()" [title]="store.i18n.templateInfo()" [attr.aria-label]="store.i18n.templateInfo()">
                <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
              </ion-button>
            }
            @if (!readOnly()) {
              <ion-button (click)="store.editMeta(b, false)" [title]="store.i18n.edit_label()">
                <ion-icon slot="icon-only" src="{{ 'edit' | svgIcon }}" />
              </ion-button>
            }
          </ion-buttons>
        }
      </ion-toolbar>
    </ion-header>

    <ion-content [scrollY]="false">
      <div class="stage">
        @if (board(); as b) {
          <okr-whiteboard-canvas
            [items]="b.items"
            [template]="store.template()"
            [i18n]="store.i18n"
            [templateTexts]="templateTexts()"
            [readOnly]="readOnly()"
            [drawingViews]="store.drawingViews()"
            [drawingI18n]="drawingI18n"
            (itemMoved)="onItemMoved($event)"
            (itemResized)="onItemResized($event)"
            (itemAdded)="onItemAdded($event)"
            (itemSelected)="onItemSelected($event)"
            (drawingOpened)="onDrawingOpened($event)"
          />
        }
      </div>
    </ion-content>
  `,
})
export class WhiteboardEditorPage {
  protected readonly store = inject(WhiteboardStore);
  private readonly route = inject(ActivatedRoute);
  protected readonly canvas = viewChild(WhiteboardCanvas);
  private readonly templateTextSignals = inject(I18nService).translateAll(getTemplateTextKeys());

  protected readonly drawingI18n = inject(I18nService).translateAll(DRAWING_UI_I18N_KEYS) as DrawingUiI18n;

  protected readonly board = computed(() => this.store.whiteboard());
  /** the board rule decides (spec 1.239 §4.3): editRoleNeeded when set, else author or content manager */
  protected readonly readOnly = computed(() => !this.store.canEdit());

  /** the blank canvas has no fields to explain */
  protected readonly hasTemplateInfo = computed(() => this.store.template().zones.length > 0);

  /** The resolved texts of the open board's template: zone names and captions (store-driven i18n). */
  protected readonly templateTexts = computed<Record<string, string>>(() => {
    const ids = Object.keys(getTemplateTextKeys([this.store.template()]));
    return Object.fromEntries(ids.map(id => [id, this.templateTextSignals[id]()]));
  });

  constructor() {
    effect(() => {
      const key = this.route.snapshot.paramMap.get('whiteboardKey');
      if (key) this.store.setWhiteboardKey(key);
    });
  }

  protected onItemMoved(move: WhiteboardItemMove): void {
    void this.store.moveItem(move.key, move.x, move.y);
  }

  protected onItemResized(resize: WhiteboardItemResize): void {
    void this.store.resizeItem(resize.key, resize.w, resize.h);
  }

  protected onItemAdded(add: WhiteboardItemAdd): void {
    void this.store.addItem(add.kind, add.x, add.y);
  }

  protected onItemSelected(item: WhiteboardItem): void {
    void this.store.editItem(item, this.readOnly());
  }

  /** double-tap on a drawing: the drawing editor (only with the board's and the drawing's edit right) */
  protected onDrawingOpened(item: WhiteboardItem): void {
    void this.store.openDrawing(item);
  }
}
