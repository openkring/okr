import { Component, computed, inject, input } from '@angular/core';
import { ActionSheetController, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';
import { FolderModel, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetOptions, keepDefaultTrue } from '@okr/shared-util-angular';
import { hasRole, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';

import { FolderStore } from './folder.store';

@Component({
  selector: 'okr-folder-list',
  standalone: true,
  imports: [
    SvgIconPipe,
    Spinner, ListFilter, EmptyList, Menu,
    IonToolbar, IonHeader, IonButtons, IonTitle, IonMenuButton, IonButton, IonIcon,
    IonContent, IonList, IonItem, IonLabel, IonPopover
  ],
  providers: [FolderStore],
  styles: [`
    /* an ancestor shown only because one of its subfolders matches the search */
    ion-item.context-only ion-label { opacity: 0.6; }
  `],
  template: `
    <ion-header>
      @if(contextMenuName() !== 'disable') {
        <ion-toolbar [color]="color()">
          @if(showMenuButton() === true) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ filteredFoldersCount() }}/{{ foldersCount() }} {{ store.i18n.plural() }}</ion-title>
          @if(!readOnly()) {
            <ion-buttons slot="end">
              @if (menuItemsStore.canOpen(contextMenuName())) {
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
              }
            </ion-buttons>
          }
        </ion-toolbar>
      }
      <okr-list-filter (searchTermChanged)="onSearchTermChange($event)" />
    </ion-header>

    <ion-content>
      @if(isLoading()) {
        <okr-spinner />
      } @else {
        @if(filteredFoldersCount() === 0) {
          <okr-empty-list [message]="store.i18n.empty()" />
        } @else {
          <ion-list>
            @for(row of folderRows(); track row.folder.okey) {
              @let folder = row.folder;
              <ion-item button [detail]="false" (click)="showActions(folder)"
                [class.context-only]="!row.isMatch" [style.--padding-start]="indent(row.depth)">
                <ion-icon slot="start" src="{{ 'folder' | svgIcon }}" />
                <ion-label>
                  <h3>{{ folder.name }}</h3>
                  <p>{{ folder.description }}</p>
                </ion-label>
              </ion-item>
            }
          </ion-list>
        }
      }
    </ion-content>
  `
})
export class FolderList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(FolderStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);

  // inputs
  public readonly contextMenuName = input.required<string>();
  public color = input('secondary');
  // keepDefaultTrue: withComponentInputBinding() sets an unbound route input to undefined,
  // which would silently drop the hamburger on the routed screen (the group view passes it
  // explicitly, so this only surfaced once the list got a route of its own).
  public showMenuButton = input(true, { transform: keepDefaultTrue });

  // data
  protected readonly filteredFolders = computed(() => this.store.filteredFolders());
  protected readonly folderRows = computed(() => this.store.folderRows());
  protected readonly foldersCount = computed(() => this.store.folders().length);
  protected readonly filteredFoldersCount = computed(() => this.filteredFolders().length);
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly currentUser = computed(() => this.store.currentUser());
  protected readonly readOnly = computed(() => !hasRole('contentAdmin', this.currentUser()) && !hasRole('privileged', this.currentUser()));
  protected readonly popupId = contextMenuId('c_folders_list');

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  /******************************** setters ******************************************* */
  protected onSearchTermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  /******************************* actions *************************************** */
  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      // 'addFolder', not 'add': this dispatches the SHARED `folder-add` menu document that
      // DocumentList already uses, so one document serves both screens (see feature-blocks).
      case 'addFolder': await this.store.add(); break;
      default: this.alertService.error(`FolderListComponent.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  protected async showActions(folder: FolderModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    actionSheetOptions.buttons.push(createActionSheetButton('folder.open', this.store.i18n.as_open(), this.imgixBaseUrl, 'folder'));
    if (hasRole('registered', this.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    }
    if (!this.readOnly()) {
      actionSheetOptions.buttons.push(createActionSheetButton('folder.edit', this.store.i18n.as_edit(), this.imgixBaseUrl, 'edit'));
    }
    if (hasRole('admin', this.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('folder.delete', this.store.i18n.as_delete(), this.imgixBaseUrl, 'trash'));
    }

    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'folder.open': await this.store.open(folder); break;
        case 'folder.edit': await this.store.edit(folder, this.readOnly()); break;
        case 'folder.delete': await this.store.delete(folder); break;
      }
    }
  }

  /******************************* helpers *************************************** */
  /** ion-item start padding: the default 16px plus one step per hierarchy level. */
  protected indent(depth: number): string {
    return `${16 + depth * 24}px`;
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
