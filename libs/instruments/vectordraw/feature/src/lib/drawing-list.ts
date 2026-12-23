import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input } from '@angular/core';
import {
  ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonLabel,
  IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar,
} from '@ionic/angular';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { DrawingModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetDivider, createActionSheetOptions } from '@okr/shared-util-angular';
import { contextMenuId, hasRole } from '@okr/shared-util-core';

import { DrawingStore } from './drawing.store';

/**
 * All drawings of the tenant the user may see (spec 1.239 §13). Tap a row for its actions: open, name and
 * rights, download, archive. The context menu (`drawing-context`, from the menu collection) offers `add`.
 */
@Component({
  selector: 'okr-drawing-list',
  standalone: true,
  imports: [
    DatePipe, SvgIconPipe, Spinner, EmptyList, ListFilter, Menu,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon, IonPopover,
    IonContent, IonLabel, IonGrid, IonRow, IonCol,
  ],
  providers: [DrawingStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }}/{{ count() }} {{ store.i18n.drawings() }}</ion-title>
        @if (hasRole('contentAdmin')) {
          <ion-buttons slot="end">
            @if (menuItemsStore.canOpen(contextMenuName())) {
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content><okr-menu [menuName]="contextMenuName()" /></ion-content>
                </ng-template>
              </ion-popover>
            }
          </ion-buttons>
        }
      </ion-toolbar>

      <okr-list-filter (searchTermChanged)="store.setSearchTerm($event)" (tagChanged)="store.setSelectedTag($event)" [tags]="tags()" />

      <ion-toolbar color="primary">
        <ion-grid>
          <ion-row>
            <ion-col size="12" size-md="6"><ion-label><strong>{{ store.i18n.col_name() }}</strong></ion-label></ion-col>
            <ion-col size="4" class="ion-hide-md-down"><ion-label><strong>{{ store.i18n.col_updated() }}</strong></ion-label></ion-col>
            <ion-col size="2" class="ion-hide-md-down"><ion-label><strong>{{ store.i18n.col_versions() }}</strong></ion-label></ion-col>
          </ion-row>
        </ion-grid>
      </ion-toolbar>
    </ion-header>

    <ion-content #content>
      @if (isLoading()) {
        <okr-spinner />
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-grid>
          @for (drawing of filtered(); track drawing.okey) {
            <ion-row class="row" (click)="showActions(drawing)">
              <ion-col size="12" size-md="6"><ion-label>{{ drawing.name }}</ion-label></ion-col>
              <ion-col size="4" class="ion-hide-md-down"><ion-label>{{ drawing.updatedAt ? (drawing.updatedAt | date:'dd.MM.yyyy HH:mm') : '' }}</ion-label></ion-col>
              <ion-col size="2" class="ion-hide-md-down"><ion-label>{{ drawing.versionCount ?? 0 }}</ion-label></ion-col>
            </ion-row>
          }
        </ion-grid>
      }
    </ion-content>
  `,
  styles: [`.row { cursor: pointer; border-bottom: 1px solid var(--ion-color-light); min-height: 44px; align-items: center; }`],
})
export class DrawingList {
  protected readonly store = inject(DrawingStore);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  // inputs
  public readonly listId = input('all');
  public readonly contextMenuName = input.required<string>();   // route :contextMenuName, e.g. 'c-drawings'

  protected readonly filtered = computed(() => this.store.filteredDrawings());
  protected readonly filteredCount = computed(() => this.filtered().length);
  protected readonly count = computed(() => this.store.drawingsCount());
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly tags = computed(() => this.store.getTags());
  protected readonly popupId = contextMenuId('c_drawings');

  public constructor() {
    // an unbound route input arrives undefined: fall back to 'all'
    effect(() => this.store.setListId(this.listId() ?? 'all'));
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return;
    switch (selectedMethod) {
      case 'add': await this.store.add(); break;
      default: this.alertService.error(`DrawingList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  protected async showActions(drawing: DrawingModel): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(options, drawing);
    await this.executeActions(options, drawing);
  }

  private addActionSheetButtons(options: ActionSheetOptions, drawing: DrawingModel): void {
    const mayEdit = this.store.mayEdit(drawing);
    options.buttons.push(createActionSheetButton('drawing.open', this.store.i18n.open(), this.imgixBaseUrl, mayEdit ? 'edit' : 'eye-on'));
    options.buttons.push(createActionSheetButton('drawing.edit', mayEdit ? this.store.i18n.edit() : this.store.i18n.view(), this.imgixBaseUrl, 'document'));
    if (drawing.documentKey) {
      options.buttons.push(createActionSheetButton('drawing.export', this.store.i18n.export(), this.imgixBaseUrl, 'download'));
      options.buttons.push(createActionSheetButton('drawing.exportNative', this.store.i18n.exportNative(), this.imgixBaseUrl, 'download'));
      options.buttons.push(createActionSheetButton('drawing.exportPdf', this.store.i18n.export_pdf(), this.imgixBaseUrl, 'download'));
    }
    if (mayEdit) {
      options.buttons.push(createActionSheetDivider());
      options.buttons.push(createActionSheetButton('drawing.archive', this.store.i18n.archive(), this.imgixBaseUrl, 'archive'));
    }
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  private async executeActions(options: ActionSheetOptions, drawing: DrawingModel): Promise<void> {
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'drawing.open': await this.store.open(drawing); break;
      case 'drawing.edit': await this.store.edit(drawing); break;
      case 'drawing.export': await this.store.exportDrawing(drawing, 'svg'); break;
      case 'drawing.exportNative': await this.store.exportDrawing(drawing, 'native'); break;
      case 'drawing.exportPdf': await this.store.exportDrawing(drawing, 'pdf'); break;
      case 'drawing.archive': await this.store.archive(drawing); break;
    }
  }

  protected hasRole(role: 'contentAdmin'): boolean {
    return hasRole(role, this.store.currentUser());
  }
}
