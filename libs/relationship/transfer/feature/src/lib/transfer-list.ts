import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, InfiniteScrollCustomEvent, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonInfiniteScroll, IonInfiniteScrollContent, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';
import { RoleName, TransferModel } from '@okr/shared-models';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions, error } from '@okr/shared-util-angular';
import { getAvatarName, getYearList, hasRole, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { AvatarDisplay } from '@okr/avatar-ui';
import { getTransferResourceName } from '@okr/relationship-transfer-util';

import { TransferStore } from './transfer.store';

type TransferSortField = 'date' | 'from' | 'to' | 'resource' | 'status';

@Component({
  selector: 'okr-transfer-list',
  standalone: true,
  imports: [
    SvgIconPipe, PrettyDatePipe,
    EmptyList, ListFilter, Spinner, AvatarDisplay, Menu,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonLabel, IonContent, IonItem, IonList, IonPopover, IonInfiniteScroll, IonInfiniteScrollContent
  ],
  providers: [TransferStore],
  styles: [`.clickable { cursor: pointer; user-select: none; }`],
  template: `
  <ion-header>
    <!-- title and actions -->
    <ion-toolbar color="secondary">
      <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
      <ion-title>{{ selectedTransfersCount()}}/{{transfersCount()}} {{ store.i18n.transfers() }}</ion-title>
      <ion-buttons slot="end">
        @if(hasRole('privileged') || hasRole('resourceAdmin')) {
          <ion-buttons slot="end">
            @if (menuItemsStore.canOpen(contextMenuName())) {
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"  (ionPopoverDidDismiss)="onPopoverDismiss($event)" >
                <ng-template>
                  <ion-content>
                    <okr-menu [menuName]="contextMenuName()"/>
                  </ion-content>
                </ng-template>
              </ion-popover>
            }
          </ion-buttons>                  }
      </ion-buttons>
    </ion-toolbar>

    <!-- search and filters -->
    <okr-list-filter 
        (searchTermChanged)="onSearchtermChange($event)"
        (tagChanged)="onTagSelected($event)" [tags]="tags()"
        (typeChanged)="onTypeSelected($event)" [types]="types()"
        (stateChanged)="onStateSelected($event)" [states]="states()"
        (yearChanged)="onYearSelected($event)"
    />

    <!-- list header -->
    <ion-toolbar color="primary">
      <ion-item lines="none" color="primary">
        <ion-label class="ion-hide-md-down clickable" (click)="setSort('date')"><strong>{{ store.i18n.date() }}{{ sortIcon('date') }}</strong></ion-label>
        <ion-label class="clickable" (click)="setSort('from')"><strong>{{ store.i18n.subject() }}{{ sortIcon('from') }}</strong></ion-label>
        <ion-label class="clickable" (click)="setSort('to')"><strong>{{ store.i18n.object() }}{{ sortIcon('to') }}</strong></ion-label>
        <ion-label class="clickable" (click)="setSort('resource')"><strong>{{ store.i18n.resource() }}{{ sortIcon('resource') }}</strong></ion-label>
        <ion-label class="ion-hide-lg-down"><strong>{{ store.i18n.name() }}</strong></ion-label>
        <ion-label class="ion-hide-lg-down clickable" (click)="setSort('status')"><strong>{{ store.i18n.state() }}{{ sortIcon('status') }}</strong></ion-label>
      </ion-item>
    </ion-toolbar>
  </ion-header>

  <!-- list data -->
  <ion-content #content>
    @if(isLoading() && transfersCount() === 0) {
      <okr-spinner />
    } @else if(selectedTransfersCount() === 0) {
      <okr-empty-list [message]="store.i18n.empty()" />
    } @else {
      <!-- rows are rendered in steps, as in person-list: about 1000 rows with avatars at once block the page -->
      <ion-list lines="inset">
        @for(transfer of visibleTransfers(); track transfer.okey) {
          <ion-item (click)="showActions(transfer)" detail="false">
            <ion-label class="ion-hide-md-down">{{transfer.dateOfTransfer | prettyDate}}</ion-label>
            <ion-label><okr-avatar-display [avatars]="transfer.subjects" /></ion-label>
            <ion-label><okr-avatar-display [avatars]="transfer.objects" /></ion-label>
            <ion-label>{{ resourceName(transfer) }}</ion-label>
            <ion-label class="ion-hide-lg-down">{{transfer.name}}</ion-label>
            <ion-label class="ion-hide-lg-down">{{transfer.state }}</ion-label>
          </ion-item>
        }
      </ion-list>
      @if(hasMore()) {
        <ion-infinite-scroll (ionInfinite)="loadMore($event)">
          <ion-infinite-scroll-content />
        </ion-infinite-scroll>
      }
    }
  </ion-content>
    `
})
export class TransferList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly popupId = contextMenuId('c_transfers');
  protected readonly store = inject(TransferStore);
  private actionSheetController = inject(ActionSheetController);

  // inputs
  public listId = input.required<string>();
  public contextMenuName = input.required<string>();

  // filters
  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected selectedTag = linkedSignal(() => this.store.selectedTag());
  protected selectedType = linkedSignal(() => this.store.selectedType());
  protected selectedState = linkedSignal(() => this.store.selectedState());
  protected selectedYear = linkedSignal(() => this.store.selectedYear());
  
  // sort state
  private sortField = signal<TransferSortField>('date');
  private sortAsc   = signal(false); // newest first: a new entry is visible without scrolling

  // data
  protected filteredTransfers = computed(() => {
    const list = this.store.filteredTransfers() ?? [];
    const field = this.sortField();
    const dir   = this.sortAsc() ? 1 : -1;
    return [...list].sort((a, b) => dir * (
      field === 'from'     ? getAvatarName(a.subjects?.[0]).localeCompare(getAvatarName(b.subjects?.[0])) :
      field === 'to'       ? getAvatarName(a.objects?.[0]).localeCompare(getAvatarName(b.objects?.[0])) :
      field === 'resource' ? getTransferResourceName(a.resource).localeCompare(getTransferResourceName(b.resource)) :
      field === 'status'   ? (a.state ?? '').localeCompare(b.state ?? '') :
                             (a.dateOfTransfer ?? '').localeCompare(b.dateOfTransfer ?? '')
    ));
  });
  // incremental rendering (ion-infinite-scroll); a new filter or sort order starts at the top again
  private readonly pageSize = 50;
  protected readonly visibleCount = linkedSignal({
    source: () => [this.searchTerm(), this.selectedTag(), this.selectedType(), this.selectedState(), this.selectedYear(), this.sortField(), this.sortAsc()],
    computation: () => this.pageSize,
  });
  protected readonly visibleTransfers = computed(() => this.filteredTransfers().slice(0, this.visibleCount()));
  protected readonly hasMore = computed(() => this.visibleCount() < this.filteredTransfers().length);
  protected transfersCount = computed(() => this.store.transfersCount());
  protected selectedTransfersCount = computed(() => this.filteredTransfers().length);
  protected isLoading = computed(() => this.store.isLoading());
  protected tags = computed(() => this.store.getTags());
  protected types = computed(() => this.store.appStore.getCategory('transfer_type'));
  protected states = computed(() => this.store.appStore.getCategory('transfer_state'));
  protected currentUser = computed(() => this.store.appStore.currentUser());
  protected readOnly = computed(() => !hasRole('resourceAdmin', this.currentUser()));

  protected years = getYearList();
  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected sortIcon(field: TransferSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  /******************************** setters (filter/sort) ******************************************* */
  protected setSort(field: TransferSortField): void {
    this.sortAsc.set(this.sortField() === field ? !this.sortAsc() : true);
    this.sortField.set(field);
  }

  protected loadMore(event: InfiniteScrollCustomEvent): void {
    this.visibleCount.update(count => count + this.pageSize);
    void event.target.complete();
  }

  protected onSearchtermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected onTagSelected(tag: string): void {
    this.store.setSelectedTag(tag);
  }

  protected onTypeSelected(type: string): void {
    this.store.setSelectedType(type);
  }

  protected onStateSelected(state: string): void {
    this.store.setSelectedState(state);
  }

  protected onYearSelected(year: number): void {
    this.store.setSelectedYear(year);
  }

  /******************************* actions *************************************** */
  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch(selectedMethod) {
      case 'add':  await this.store.add(this.readOnly()); break;
      case 'exportRaw': await this.store.export("raw"); break;
      default: error(undefined, `TransferListComponent.call: unknown method ${selectedMethod}`);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a Transfer. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param transfer 
   */
  protected async showActions(transfer: TransferModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, transfer);
    await this.executeActions(actionSheetOptions, transfer);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param transfer 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, transfer: TransferModel): void {
    if (!this.readOnly()) {
      actionSheetOptions.buttons.push(createActionSheetButton('transfer.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('transfer.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (hasRole('admin', this.store.appStore.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('transfer.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
    if (actionSheetOptions.buttons.length === 1) { // only cancel button
      actionSheetOptions.buttons = [];
    }
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param transfer 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, transfer: TransferModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'transfer.delete':
          await this.store.delete(transfer, this.readOnly());
          break;
        case 'transfer.edit':
          await this.store.edit(transfer, this.readOnly());
          break;
        case 'transfer.view':
          await this.store.edit(transfer, true);
          break;
      }
    }
  }

  /******************************* helpers *************************************** */
  protected resourceName(transfer: TransferModel): string {
    return getTransferResourceName(transfer.resource);
  }

  protected hasRole(role?: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  } 
}
