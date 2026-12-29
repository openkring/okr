import { Component, computed, inject, input } from '@angular/core';
import { ActionSheetController, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { MindmapModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetOptions, keepDefaultTrue } from '@okr/shared-util-angular';
import { contextMenuId } from '@okr/shared-util-core';

import { isBoardContentManager } from '@okr/instruments-whiteboard-util';

import { MindmapStore } from './mindmap.store';

/** The mindmaps the user may see: a tap offers open, edit details and delete, the context menu adds one. */
@Component({
  selector: 'okr-mindmap-list',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, ListFilter, EmptyList, Menu,
    IonToolbar, IonHeader, IonButtons, IonTitle, IonMenuButton, IonButton, IonIcon, IonContent, IonList, IonItem, IonLabel, IonPopover,
  ],
  providers: [MindmapStore],
  template: `
    <ion-header>
      @if (contextMenuName() !== 'disable') {
        <ion-toolbar [color]="color()">
          @if (showMenuButton()) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ filteredCount() }}/{{ totalCount() }} {{ store.i18n.plural() }}</ion-title>
          @if (store.canAdd() && menuItemsStore.canOpen(contextMenuName())) {
            <ion-buttons slot="end">
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content>
                    <okr-menu [menuName]="contextMenuName()" />
                  </ion-content>
                </ng-template>
              </ion-popover>
            </ion-buttons>
          }
        </ion-toolbar>
      }
      <okr-list-filter (searchTermChanged)="store.setSearchTerm($event)" />
    </ion-header>

    <ion-content>
      @if (store.mindmapsResource.isLoading()) {
        <okr-spinner />
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-list>
          @for (mindmap of store.filteredMindmaps(); track mindmap.okey) {
            <ion-item button (click)="showActions(mindmap)">
              <ion-icon slot="start" src="{{ 'branch' | svgIcon }}" />
              <ion-label>
                <h3>{{ mindmap.name }}</h3>
                <p>{{ mindmap.description }}</p>
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class MindmapList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(MindmapStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);

  public readonly contextMenuName = input.required<string>();
  public readonly color = input('secondary');
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone routes
  public readonly showMenuButton = input(true, { transform: keepDefaultTrue });

  protected readonly totalCount = computed(() => this.store.mindmaps().length);
  protected readonly filteredCount = computed(() => this.store.filteredMindmaps().length);
  protected readonly popupId = contextMenuId('c_mindmaps_list');

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return;
    if (selectedMethod === 'add') await this.store.add();
    else this.alertService.error(`MindmapList.onPopoverDismiss: unknown method ${selectedMethod}`);
  }

  protected async showActions(mindmap: MindmapModel): Promise<void> {
    const i18n = this.store.i18n;
    const options = createActionSheetOptions(i18n.as_title());
    options.buttons.push(createActionSheetButton('mindmap.open', i18n.as_open(), this.imgixBaseUrl, 'eye-on'));
    if (this.store.mayEdit(mindmap)) {
      options.buttons.push(createActionSheetButton('mindmap.edit', i18n.as_edit(), this.imgixBaseUrl, 'edit'));
    }
    // the database lets only content managers delete
    if (isBoardContentManager(this.store.currentUser()?.roles)) {
      options.buttons.push(createActionSheetButton('mindmap.delete', i18n.as_delete(), this.imgixBaseUrl, 'trash'));
    }
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), this.imgixBaseUrl, 'cancel'));

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    switch (data?.action) {
      case 'mindmap.open': await this.store.open(mindmap.okey); break;
      case 'mindmap.edit': await this.store.edit(mindmap, false); break;
      case 'mindmap.delete': await this.store.delete(mindmap); break;
    }
  }
}
