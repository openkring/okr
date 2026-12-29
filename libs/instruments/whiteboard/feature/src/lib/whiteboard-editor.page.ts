import { ChangeDetectionStrategy, Component, computed, effect, inject, Signal, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { IonBackButton, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { contextMenuId } from '@okr/shared-util-core';

import { DRAWING_UI_I18N_KEYS, DrawingUiI18n } from '@okr/instruments-vectordraw-ui';
import { WhiteboardCanvas, WhiteboardItemAdd, WhiteboardItemMove, WhiteboardItemResize } from '@okr/instruments-whiteboard-ui';
import { getTemplateTextKeys } from '@okr/instruments-whiteboard-util';
import type { WhiteboardItem } from '@okr/shared-models';

import { WhiteboardStore } from './whiteboard.store';

type MenuAction = 'settings' | 'addLabel' | 'addDrawing' | 'addIcon' | 'print' | 'share' | 'export';
interface MenuRow { action: MenuAction; icon: string; label: Signal<string>; }

/**
 * Full-page canvas editor for one whiteboard. Reads `:whiteboardKey` from the route, streams the
 * board live from the store and hosts the dumb `WhiteboardCanvas`, translating its intents into
 * store writes: a move → `moveItem` (single position write on pointerup), a drag on the corner handle → `resizeItem`, a tap → `editItem`
 * (per-item modal), the plus button → `addItem` (a note), a double-tap on a
 * drawing → `openDrawing` (drawing editor page). Store is component-provided (DI contract).
 *
 * The context menu holds everything else: settings, add text / drawing / icon, print, share, export. Its rows are fixed in code, not
 * `menuItems`: they act on the open board only, and every tenant with whiteboards gets them without provisioning.
 */
@Component({
  selector: 'okr-whiteboard-editor-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [WhiteboardStore],
  imports: [
    SvgIconPipe, WhiteboardCanvas,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonButton, IonIcon, IonTitle, IonContent,
    IonPopover, IonList, IonItem, IonLabel,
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
        @if (board()) {
          <ion-buttons slot="end">
            @if (hasTemplateInfo()) {
              <ion-button (click)="store.showTemplateInfo()" [title]="store.i18n.templateInfo()" [attr.aria-label]="store.i18n.templateInfo()">
                <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
              </ion-button>
            }
            <ion-button id="{{ popupId }}" [title]="store.i18n.tools_menu()" [attr.aria-label]="store.i18n.tools_menu()">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true">
              <ng-template>
                <ion-content>
                  <ion-list lines="none">
                    @for (row of menuRows(); track row.action) {
                      <ion-item button [detail]="false" (click)="onMenuAction(row.action)">
                        <ion-icon slot="start" src="{{ row.icon | svgIcon }}" aria-hidden="true" />
                        <ion-label>{{ row.label() }}</ion-label>
                      </ion-item>
                    }
                  </ion-list>
                </ion-content>
              </ng-template>
            </ion-popover>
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
            [rotated]="store.isRotated()"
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

  protected readonly popupId = contextMenuId('c_whiteboard_editor');

  /** Who may not change the board still prints, shares and exports it. */
  protected readonly menuRows = computed<MenuRow[]>(() => {
    const i18n = this.store.i18n;
    const rows: MenuRow[] = [];
    if (!this.readOnly()) {
      rows.push(
        { action: 'settings', icon: 'cog', label: i18n.tools_settings },
        { action: 'addLabel', icon: 'text', label: i18n.addLabel },
        { action: 'addDrawing', icon: 'color', label: i18n.addDrawing },
        { action: 'addIcon', icon: 'icons', label: i18n.addIcon },
      );
    }
    // the native WebViews have no reliable window.print(); there the exported image goes to the share sheet
    if (!Capacitor.isNativePlatform()) rows.push({ action: 'print', icon: 'print', label: i18n.tools_print });
    rows.push(
      { action: 'share', icon: 'send', label: i18n.tools_share },
      { action: 'export', icon: 'download', label: i18n.tools_export },
    );
    return rows;
  });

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

  protected async onMenuAction(action: MenuAction): Promise<void> {
    const board = this.board();
    if (!board) return;
    switch (action) {
      case 'settings': await this.store.editMeta(board, false); break;
      case 'addLabel': this.canvas()?.addItem('label'); break;
      case 'addDrawing': this.canvas()?.addItem('drawing'); break;
      case 'addIcon': this.canvas()?.addItem('icon'); break;
      case 'print': await this.store.print(this.templateTexts()); break;
      case 'share': await this.store.share(); break;
      case 'export': await this.store.exportBoard(this.templateTexts()); break;
    }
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
