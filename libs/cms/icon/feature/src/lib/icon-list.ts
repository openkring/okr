import { Component, computed, inject, input, linkedSignal } from '@angular/core';
import {
  ActionSheetController, ActionSheetOptions,
  IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader,
  IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover,
  IonRow, IonThumbnail, IonTitle, IonToolbar,
  PopoverController, ToastController
} from '@ionic/angular';
import { IconModel, RoleName } from '@okr/shared-models';
import { FileSizePipe, PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { copyToClipboardWithConfirmation, createActionSheetButton, createActionSheetOptions, dismissOverlay, error, keepDefaultTrue } from '@okr/shared-util-angular';
import { canWriteTenant, contextMenuId, hasRole, isOperator } from '@okr/shared-util-core';

import { ICON_SETS, IconStore } from './icon.store';

@Component({
  selector: 'okr-icon-list',
  standalone: true,
  imports: [
    SvgIconPipe, FileSizePipe, PrettyDatePipe,
    Spinner, EmptyList, ListFilter,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonGrid, IonRow, IonCol, IonLabel, IonContent, IonItem, IonList, IonPopover, IonThumbnail
  ],
  providers: [IconStore],
  styles: [`
    ion-card-content { padding: 0px;}
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important;}
    ion-textarea { margin-top: 10px;}
    .icon-grid-cell {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      aspect-ratio: 1 / 1;
      background: var(--ion-color-light);
      border-radius: 8px;
      padding: 12%;
      box-sizing: border-box;
    }
    .icon-grid-img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .icon-grid-label {
      font-size: 0.75rem;
      margin: 4px 0 8px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-align: center;
    }
  `],
  template: `
    <ion-header>
      @if(contextMenuName() !== 'disable') {
        <ion-toolbar color="secondary">
          @if(showMenuButton() === true) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ filteredCount() }}/{{ store.iconsCount() }} {{ store.i18n.icons() }}</ion-title>
          @if(hasRole('privileged') || hasRole('admin')) {
            <ion-buttons slot="end">
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon}}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"
                (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content>
                    <ion-list>
                      <ion-item button (click)="addIcon()">
                        <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />
                        <ion-label>{{ store.i18n.create() }}</ion-label>
                      </ion-item>
                      <ion-item button (click)="dismissPopover('exportRaw')">
                        <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />
                        <ion-label>{{ store.i18n.exportRaw() }}</ion-label>
                      </ion-item>
                      @if(hasRole('admin')) {
                        <ion-item button (click)="dismissPopover('sync')">
                          <ion-icon slot="start" src="{{ 'sync' | svgIcon }}" />
                          <ion-label>{{ store.i18n.sync() }}</ion-label>
                        </ion-item>
                      }
                    </ion-list>
                  </ion-content>
                </ng-template>
              </ion-popover>
            </ion-buttons>
          }
        </ion-toolbar>
      }

      <!-- search and filters -->
      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        (tagChanged)="onTagSelected($event)" [tags]="tags()"
        [strings]="iconSets" [selectedString]="store.selectedDir()" (stringsChanged)="store.setSelectedDir($event)"
        [initialView]="view()" (viewToggleChanged)="onViewChange($event)"
      />

      <!-- list header -->
      @if(isListView()) {
        <ion-toolbar color="primary">
          <ion-grid>
            <ion-row>
              <ion-col size="5" size-md="4">
                <ion-label><strong>{{ store.i18n.name_label() }}</strong></ion-label>
              </ion-col>
              <ion-col size="3" size-md="3" class="ion-hide-md-down">
                <ion-label><strong>{{ store.i18n.type_label() }}</strong></ion-label>
              </ion-col>
              <ion-col size="2">
                <ion-label><strong>{{ store.i18n.size_label() }}</strong></ion-label>
              </ion-col>
              <ion-col size="2">
                <ion-label><strong>{{ store.i18n.updated() }}</strong></ion-label>
              </ion-col>
            </ion-row>
          </ion-grid>
        </ion-toolbar>
      }
    </ion-header>

  <!-- list data -->
    <ion-content>
      @if(store.isLoading()) {
        <okr-spinner />
      } @else if(store.filteredIcons().length === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else if(isListView()) {
        <!-- list view -->
        <ion-list lines="inset">
          @for(icon of store.filteredIcons(); track icon.okey) {
            <ion-item (click)="showActions(icon)">
              <ion-thumbnail slot="start">
                <img [src]="icon.name | svgIcon:icon.type" [alt]="icon.name" />
              </ion-thumbnail>
              <ion-label>{{ icon.name }}</ion-label>
              <ion-label class="ion-hide-md-down">{{ icon.type }}</ion-label>
              <ion-label>{{ icon.size | fileSize }}</ion-label>
              <ion-label>{{ icon.updated | prettyDate }}</ion-label>
            </ion-item>
          }
        </ion-list>
      } @else {
        <!-- grid view -->
        <ion-grid>
          <ion-row>
            @for(icon of store.filteredIcons(); track icon.okey) {
              <ion-col size="4" size-md="3" size-xl="2" (click)="showActions(icon)">
                <div class="icon-grid-cell">
                  <img class="icon-grid-img" [src]="icon.name | svgIcon:icon.type" [alt]="icon.name" />
                </div>
                <p class="icon-grid-label">{{ icon.name }}</p>
              </ion-col>
            }
          </ion-row>
        </ion-grid>
      }
    </ion-content>
  `
})
export class IconList {
  protected readonly store = inject(IconStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly toastController = inject(ToastController);
  private readonly popoverController = inject(PopoverController);

  // inputs
  public listId = input.required<string>(); // always all
  public contextMenuName = input.required<string>();
  public color = input('secondary');
  public view = input<'list' | 'grid'>('grid'); // initial view mode
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone
  public showMenuButton = input(true, { transform: keepDefaultTrue });

  // filters
  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected selectedTag = linkedSignal(() => this.store.selectedTag());

  // data
  protected isListView = linkedSignal(() => this.view() === 'grid');

  protected filteredCount = computed(() => this.store.filteredIcons().length);
  protected readonly popupId = contextMenuId('c_icon');
  protected currentUser = computed(() => this.store.currentUser());
  protected readOnly = computed(() => !hasRole('contentAdmin', this.currentUser()));
  protected tags = computed(() => this.store.tags());

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;
  protected iconSets = ICON_SETS;

  /******************************** setters (filter) ******************************************* */
  protected onTagSelected(tag: string): void {
    this.store.setSelectedTag(tag);
  }

  /******************************* context menu *************************************** */
  protected async dismissPopover(action: string): Promise<void> {
    await dismissOverlay(this.popoverController, action);
  }

  /**
   * Opens the file dialog straight from the click, not from `ionPopoverDidDismiss`: Safari opens a
   * file dialog only inside the tap that asked for it, and the dismiss animation outlives that tap,
   * so the dialog silently never appeared. `store.add` reaches `pickFile` without an await before it.
   */
  protected addIcon(): void {
    void this.store.add(this.readOnly());
    void this.dismissPopover('');
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      case 'exportRaw': await this.store.export('raw'); break;
      case 'sync': await this.store.sync(); break;
      default: error(undefined, `IconList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  /******************************* actions *************************************** */
  protected async showActions(icon: IconModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, icon);
    await this.executeActions(actionSheetOptions, icon);
  }

  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, icon: IconModel): void {
    actionSheetOptions.buttons.push(createActionSheetButton('icon.copy', this.store.i18n.copy(), this.imgixBaseUrl, 'copy'));
    // a 'system' icon is shared by every tenant; only the operator may change it (firestore.rules canWriteTenant)
    const canWrite = canWriteTenant(icon, this.store.tenantId(), isOperator(this.currentUser()));
    if (!canWrite) {
      actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
      return;
    }
    actionSheetOptions.buttons.push(createActionSheetButton('icon.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
    if (hasRole('admin', this.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('icon.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  private async executeActions(actionSheetOptions: ActionSheetOptions, icon: IconModel): Promise<void> {
    const actionSheet = await this.actionSheetController.create(actionSheetOptions);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    if (data) {
      switch (data.action) {
        case 'icon.copy':
          await copyToClipboardWithConfirmation(this.toastController, icon.name);
          break;
        case 'icon.edit':
          await this.store.edit(icon, false, this.readOnly());
          break;
        case 'icon.delete':
          await this.store.delete(icon, this.readOnly());
          break;
      }
    }
  }

  /******************************* helpers *************************************** */
  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

  protected onViewChange(showList: boolean): void {
    this.isListView.set(showList);
  }
}
