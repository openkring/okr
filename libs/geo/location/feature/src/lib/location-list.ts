import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonChip, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar } from '@ionic/angular';
import { LocationModel, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { hasRole, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { isSharedPlace } from '@okr/location-util';

import { LocationStore } from './location.store';

type LocationSortField = 'name' | 'type';

@Component({
  selector: 'okr-location-all-list',
  standalone: true,
  imports: [
    SvgIconPipe,
    Spinner, EmptyList, Menu, ListFilter,
    IonToolbar, IonButton, IonIcon, IonLabel, IonChip, IonHeader, IonButtons, 
    IonTitle, IonMenuButton, IonContent, IonItem,     IonGrid, IonRow, IonCol, IonList, IonPopover
  ],
  providers: [LocationStore],
  styles: [`.clickable { cursor: pointer; user-select: none; }`],
  template: `
  <ion-header>
      <!-- title and context menu -->
    <ion-toolbar color="secondary" id="bkheader">
      <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
      <ion-title>{{ selectedLocationsCount()}}/{{locationsCount()}} {{ store.i18n.locations() }}</ion-title>
      @if(hasRole('privileged') || hasRole('admin')) {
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
        </ion-buttons>          
      }
    </ion-toolbar>

    <!-- description -->
    <ion-toolbar class="ion-hide-md-down">
      <ion-item lines="none">
        <ion-label>{{ store.i18n.description() }}</ion-label>
      </ion-item>
    </ion-toolbar>

    <!-- search and filters -->
    <okr-list-filter
      (searchTermChanged)="onSearchtermChange($event)"
      (tagChanged)="onTagSelected($event)" [tags]="sharedMode() ? '' : tags()"
      (typeChanged)="onTypeSelected($event)" [types]="sharedMode() ? undefined : types()"
    />

    <!-- shared places: browse the hierarchy continent › country › … -->
    <ion-toolbar>
      <ion-chip [outline]="!sharedMode()" [color]="sharedMode() ? 'primary' : undefined" (click)="store.toggleSharedMode()">
        <ion-label>{{ store.i18n.shared_filter() }}</ion-label>
      </ion-chip>
    </ion-toolbar>

    <!-- list header -->
    <ion-toolbar color="primary">
      <ion-item color="primary" lines="none">
        <ion-grid>
          <ion-row>
            <ion-col size="8" class="clickable" (click)="setSort('name')">
              <ion-label><strong>{{ store.i18n.name() }}{{ sortIcon('name') }}</strong></ion-label>
            </ion-col>
            <ion-col size="4" class="clickable" (click)="setSort('type')">
                <ion-label><strong>{{ store.i18n.type() }}{{ sortIcon('type') }}</strong></ion-label>
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-item>
    </ion-toolbar>
  </ion-header>

  <!-- Data -->
<ion-content #content>
  @if (sharedMode() && sharedPath().length > 0) {
    <ion-item button detail="false" lines="inset" (click)="store.drillUp()">
      <ion-icon slot="start" src="{{'arrow-back' | svgIcon }}" />
      <ion-label>
        <h3>{{ store.i18n.shared_up() }}</h3>
        <p>{{ sharedPathNames() }}</p>
      </ion-label>
    </ion-item>
  }
  @if(isLoading()) {
    <okr-spinner />
  } @else {
    @if (selectedLocationsCount() === 0) {
      <okr-empty-list [message]="store.i18n.empty()" />
    } @else {
      <ion-list lines="inset">
        @for(location of filteredLocations(); track location.okey) {
          <ion-item (click)="onItemClick(location)" (contextmenu)="onItemContextMenu($event, location)">
            <ion-label>{{ location.name }}</ion-label>
            <ion-label>{{ location.type }}</ion-label>
            @if (sharedMode()) {
              <ion-button slot="end" fill="clear" (click)="$event.stopPropagation(); showActions(location)">
                <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
            }
          </ion-item>
        }
      </ion-list> 
    }
  }
</ion-content>
  `
})
export class LocationList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected store = inject(LocationStore);
  private actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);

  // inputs
  public listId = input.required<string>();
  public contextMenuName = input.required<string>();

  // filters
  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected selectedTag = linkedSignal(() => this.store.selectedTag());
  protected selectedType = linkedSignal(() => this.store.selectedType());

  // sort state
  private sortField = signal<LocationSortField>('name');
  private sortAsc   = signal(true);

  // fields
  protected filteredLocations = computed(() => {
    const list = this.store.filteredLocations() ?? [];
    const field = this.sortField();
    const dir   = this.sortAsc() ? 1 : -1;
    return [...list].sort((a, b) => dir * (
      field === 'type' ? (a.type ?? '').localeCompare(b.type ?? '') :
                         (a.name ?? '').localeCompare(b.name ?? '')
    ));
  });
  protected sharedMode = computed(() => this.store.sharedMode());
  protected sharedPath = computed(() => this.store.sharedPath());
  protected sharedPathNames = computed(() => this.sharedPath().map(p => p.name).join(' › '));
  protected locationsCount = computed(() => this.store.locationsCount());
  protected selectedLocationsCount = computed(() => this.filteredLocations().length);
  protected isLoading = computed(() => this.store.isLoading());
  protected tags = computed(() => this.store.getTags());
  protected types = computed(() => this.store.appStore.getCategory('location_type'))
  protected readonly popupId = contextMenuId('c_locations');
  protected currentUser = computed(() => this.store.currentUser());
  protected readOnly = computed(() => !hasRole('contentAdmin', this.currentUser()));

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected sortIcon(field: LocationSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  /******************************** setters (filter/sort) ******************************************* */
  protected setSort(field: LocationSortField): void {
    this.sortAsc.set(this.sortField() === field ? !this.sortAsc() : true);
    this.sortField.set(field);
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

  /******************************* actions *************************************** */
  /** a tap opens the actions of a tenant place; in the shared hierarchy it drills into the children */
  protected async onItemClick(location: LocationModel): Promise<void> {
    // a locality is a leaf of the hierarchy: nothing to drill into, so it opens the actions
    if (this.sharedMode() && location.type !== 'locality') this.store.drillInto(location);
    else await this.showActions(location);
  }

  /** secondary click / long press in the shared hierarchy keeps the actions («open» …) reachable */
  protected async onItemContextMenu(event: Event, location: LocationModel): Promise<void> {
    if (!this.sharedMode()) return;
    event.preventDefault();
    await this.showActions(location);
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch(selectedMethod) {
      case 'add':  await this.store.add(this.readOnly()); break;
      case 'showOnMap': await this.store.showOnMap(); break;
      case 'exportRaw': await this.store.export("raw"); break;
      default: this.alertService.error(`LocationListComponent.call: unknown method ${selectedMethod}`);
    }
  }

 /**
   * Displays an ActionSheet with all possible actions on a Location. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param location 
   */
  protected async showActions(location: LocationModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, location);
    await this.executeActions(actionSheetOptions, location);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param location 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, location: LocationModel): void {
    if (!this.readOnly() && !isSharedPlace(location)) {
      actionSheetOptions.buttons.push(createActionSheetButton('location.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
      actionSheetOptions.buttons.push(createActionSheetButton('location.convert', this.store.i18n.convert(), this.imgixBaseUrl, 'edit'));
    } else {
      actionSheetOptions.buttons.push(createActionSheetButton('location.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    }
    if (hasRole('admin', this.currentUser()) && !isSharedPlace(location)) {
      actionSheetOptions.buttons.push(createActionSheetButton('location.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('location.showOnMap', this.store.i18n.show(), this.imgixBaseUrl, 'location'));
    actionSheetOptions.buttons.push(createActionSheetButton('location.copy_coord', this.store.i18n.copy_coord(), this.imgixBaseUrl, 'copy'));
    actionSheetOptions.buttons.push(createActionSheetButton('location.copy_w3w', this.store.i18n.copy_w3w(), this.imgixBaseUrl, 'copy'));
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param location 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, location: LocationModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'location.delete':
          await this.store.delete(location, this.readOnly());
          break;
        case 'location.edit':
          await this.store.edit(location, this.readOnly());
          break;
        case 'location.view':
          await this.store.edit(location, true);
          break;
        case 'location.showOnMap':
          await this.store.showOnMap(location);
          break;
        case 'location.convert': 
          await this.store.convert(location);
          break;
        case 'location.copy_coord':
          await this.store.copy(location, false);
          break;        
        case 'location.copy_w3w':
          await this.store.copy(location, true);
          break;
      }
    }
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }
}



