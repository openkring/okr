import { Component, computed, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ActionSheetController, IonBackButton, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonListHeader, IonNote, IonReorder, IonReorderGroup, IonTitle, IonToolbar, ItemReorderEventDetail } from '@ionic/angular';

import { PresentationItem, PresentationItemKind, PresentationStop } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService, createActionSheetButton, createActionSheetOptions, navigateByUrl } from '@okr/shared-util-angular';

import { PresentationCanvas, PresentationItemMove, PresentationItemResize, PresentationStopMove } from '@okr/instruments-presentation-ui';
import { canEditOnViewport, DEFAULT_ITEM_SIZE, Rect } from '@okr/instruments-presentation-util';

import { PresentationSectionItem } from './presentation-section-item';
import { PresentationStore } from './presentation.store';

const ITEM_KINDS: PresentationItemKind[] = ['text', 'image', 'video', 'document', 'section', 'frame'];

/**
 * Full-page editor of one presentation (`/presentation/edit/:presentationKey`). Hosts the dumb
 * `PresentationCanvas` in edit mode with the path drawn, a toolbar (add content, add stops,
 * present) and a side list of the stops (drag to reorder, tap to edit). Every canvas intent becomes
 * one store write, which the store applies to the latest streamed presentation.
 *
 * Below `EDIT_MIN_WIDTH` (phones) editing is not offered: a short note and «Präsentieren» show instead.
 */
@Component({
  selector: 'okr-presentation-editor-page',
  standalone: true,
  providers: [PresentationStore],
  imports: [
    SvgIconPipe, PresentationCanvas, PresentationSectionItem,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonButton, IonIcon, IonTitle, IonContent,
    IonList, IonListHeader, IonItem, IonLabel, IonNote, IonReorderGroup, IonReorder,
  ],
  styles: [`
    .editor { position: absolute; inset: 0; display: flex; }
    .stage { position: relative; flex: 1 1 auto; min-width: 0; }
    .stops { flex: 0 0 260px; overflow-y: auto; border-inline-start: 1px solid var(--ion-color-light-shade); }
    .note { padding: 16px; }
    .empty { position: absolute; inset: auto 0 16px 0; text-align: center; pointer-events: none; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start">
          <ion-back-button defaultHref="/presentation/all/c-presentations" />
        </ion-buttons>
        <ion-title>{{ presentation()?.name || store.i18n.presentation() }}</ion-title>
        <ion-buttons slot="end">
          @if (canEditHere() && presentation(); as p) {
            <ion-button (click)="store.editMeta(p)" [title]="store.i18n.settings_label()">
              <ion-icon slot="icon-only" src="{{ 'settings' | svgIcon }}" />
            </ion-button>
          }
          <ion-button (click)="openPrint()" [title]="store.i18n.print()">
            <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />{{ store.i18n.pdf() }}
          </ion-button>
          <ion-button (click)="present()" [title]="store.i18n.present()">
            <ion-icon slot="icon-only" src="{{ 'play' | svgIcon }}" />
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
      @if (canEditHere()) {
        <ion-toolbar color="light">
          <ion-buttons slot="start">
            <ion-button (click)="chooseContent()">
              <ion-icon slot="start" src="{{ 'add' | svgIcon }}" />{{ store.i18n.addContent() }}
            </ion-button>
            <ion-button (click)="addItemStop()" [disabled]="!selectedKey()">{{ store.i18n.addStopItem() }}</ion-button>
            <ion-button (click)="addViewportStop()" [disabled]="!viewport()">{{ store.i18n.addStopViewport() }}</ion-button>
            <ion-button (click)="store.addStop('overview')">{{ store.i18n.addStopOverview() }}</ion-button>
          </ion-buttons>
        </ion-toolbar>
      }
    </ion-header>

    <ion-content [scrollY]="!canEditHere()">
      @if (!wideEnough()) {
        <div class="note">
          <p>{{ store.i18n.editOnLargerScreen() }}</p>
          <ion-button (click)="present()">
            <ion-icon slot="start" src="{{ 'play' | svgIcon }}" />{{ store.i18n.present() }}
          </ion-button>
        </div>
      } @else if (presentation(); as p) {
        <div class="editor">
          <div class="stage">
            <okr-presentation-canvas
              [items]="p.items"
              [stops]="p.stops"
              [mode]="store.canEdit() ? 'edit' : 'view'"
              [showPath]="true"
              [background]="p.background"
              [selectedKey]="selectedKey()"
              [itemTemplate]="sectionTemplate"
              [i18n]="store.i18n"
              (itemMoved)="onItemMoved($event)"
              (itemResized)="onItemResized($event)"
              (itemSelected)="onItemSelected($event)"
              (stopSelected)="onStopSelected($event)"
              (stopMoved)="onStopMoved($event)"
              (viewportChanged)="viewport.set($event)"
            />
            @if (p.items.length === 0) {
              <ion-note class="empty">{{ store.i18n.emptyCanvas() }}</ion-note>
            }
          </div>
          @if (store.canEdit()) {
            <div class="stops">
              <ion-list>
                <ion-list-header>{{ store.i18n.stops() }}</ion-list-header>
                @if (p.stops.length === 0) {
                  <ion-item lines="none"><ion-note>{{ store.i18n.noStops() }}</ion-note></ion-item>
                }
                <ion-reorder-group [disabled]="false" (ionItemReorder)="onStopsReordered($any($event))">
                  @for (stop of p.stops; track stop.key; let i = $index) {
                    <ion-item button (click)="onStopSelected(stop)">
                      <ion-label>{{ i + 1 }}. {{ stopLabel(stop) }}</ion-label>
                      <ion-reorder slot="end" />
                    </ion-item>
                  }
                </ion-reorder-group>
              </ion-list>
            </div>
          }
        </div>
      }
    </ion-content>

    <ng-template #sectionTemplate let-item>
      <okr-presentation-section-item [sectionKey]="item.refKey" [i18n]="store.i18n" [currentUser]="store.currentUser()" />
    </ng-template>
  `,
})
export class PresentationEditorPage {
  protected readonly store = inject(PresentationStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly router = inject(Router);

  /** Route param, bound by withComponentInputBinding(). */
  public readonly presentationKey = input('');

  protected readonly presentation = computed(() => this.store.presentation());
  protected readonly selectedKey = signal('');
  /** The canvas area currently on screen, in canvas coordinates (for viewport stops and new items). */
  protected readonly viewport = signal<Rect | undefined>(undefined);

  private readonly windowWidth = signal(typeof window === 'undefined' ? 0 : window.innerWidth);
  protected readonly wideEnough = computed(() => canEditOnViewport(this.windowWidth()));
  protected readonly canEditHere = computed(() => this.store.canEdit() && this.wideEnough());

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    effect(() => {
      const key = this.presentationKey();
      if (key) this.store.setPresentationKey(key);
    });
    if (typeof window !== 'undefined') {
      const onResize = (): void => this.windowWidth.set(window.innerWidth);
      window.addEventListener('resize', onResize);
      inject(DestroyRef).onDestroy(() => window.removeEventListener('resize', onResize));
    }
  }

  /*-------------------------- canvas intents --------------------------------*/

  protected onItemMoved(move: PresentationItemMove): void {
    void this.store.moveItem(move.key, move.x, move.y);
  }

  protected onItemResized(resize: PresentationItemResize): void {
    void this.store.resizeItem(resize.key, resize.w, resize.h);
  }

  /** First tap selects an item, a second tap on the selected item opens its edit modal. */
  protected onItemSelected(item: PresentationItem): void {
    if (this.selectedKey() === item.key) {
      void this.store.editItem(item);
    } else {
      this.selectedKey.set(item.key);
    }
  }

  protected onStopSelected(stop: PresentationStop): void {
    void this.store.editStop(stop);
  }

  protected onStopMoved(move: PresentationStopMove): void {
    void this.store.moveStop(move.from, move.to);
  }

  protected onStopsReordered(event: CustomEvent<ItemReorderEventDetail>): void {
    const { from, to } = event.detail;
    event.detail.complete(false); // the list re-renders from the streamed presentation
    if (from !== to) void this.store.moveStop(from, to);
  }

  /*-------------------------- toolbar --------------------------------*/

  protected async chooseContent(): Promise<void> {
    const i18n = this.store.i18n;
    const options = createActionSheetOptions(i18n.addContent());
    for (const kind of ITEM_KINDS) {
      options.buttons.push(createActionSheetButton(kind, i18n[`kind_${kind}`](), this.imgixBaseUrl));
    }
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    const kind = data?.action as PresentationItemKind | undefined;
    if (!kind || !ITEM_KINDS.includes(kind)) return;
    const { x, y } = this.placement(kind);
    await this.store.addContent(kind, x, y);
  }

  protected addItemStop(): void {
    const key = this.selectedKey();
    if (key) void this.store.addStop('item', key);
  }

  protected addViewportStop(): void {
    const rect = this.viewport();
    if (rect) void this.store.addStop('viewport', undefined, rect);
  }

  protected async present(): Promise<void> {
    const key = this.presentation()?.okey ?? this.presentationKey();
    if (!key) return;
    const url = `/presentation/${key}`;
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }

  protected async openPrint(): Promise<void> {
    const key = this.presentation()?.okey ?? this.presentationKey();
    if (!key) return;
    const url = `/presentation/print/${key}`;
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }

  protected stopLabel(stop: PresentationStop): string {
    const i18n = this.store.i18n;
    if (stop.kind === 'item') {
      const item = this.presentation()?.items.find(i => i.key === stop.itemKey);
      const name = item?.text?.trim().split('\n')[0];
      return name ? name : item ? i18n[`kind_${item.kind}`]() : i18n.stopKind_item();
    }
    return stop.kind === 'viewport' ? i18n.stopKind_viewport() : i18n.stopKind_overview();
  }

  /** New items land centred in the visible part of the canvas. */
  private placement(kind: PresentationItemKind): { x: number; y: number } {
    const size = DEFAULT_ITEM_SIZE[kind];
    const view = this.viewport();
    if (!view) return { x: 0, y: 0 };
    return { x: Math.round(view.x + (view.w - size.w) / 2), y: Math.round(view.y + (view.h - size.h) / 2) };
  }
}
