import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar } from '@ionic/angular';
import { RoleName, SectionModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { OkrListSkeleton, EmptyList, ErrorBanner, ListFilter } from '@okr/shared-ui';
import { contextMenuId, hasRole } from '@okr/shared-util-core';
import { AlertService, createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { sectionSupportsImages } from '@okr/cms-section-util';

import { SectionStore } from './section.store';
import { SectionImageService, SectionImageUploadLabels } from './section-image.service';

type SectionSortField = 'id' | 'name' | 'type';

@Component({
  selector: 'okr-section-all-list',
  standalone: true,
  imports: [
    SvgIconPipe, Menu,
    OkrListSkeleton, EmptyList, ErrorBanner, ListFilter,
    IonToolbar, IonButton, IonIcon, IonLabel, IonHeader, IonButtons,
    IonTitle, IonMenuButton, IonPopover, IonContent, IonItem, IonGrid, IonRow, IonCol, IonList
  ],
  styles: [`.clickable { cursor: pointer; user-select: none; }`],
  template: `
  <ion-header>
    <!-- page header -->
    <ion-toolbar color="secondary" id="bkheader">
      <ion-buttons slot="start"><ion-menu-button></ion-menu-button></ion-buttons>
      <ion-title>{{ selectedSectionsCount() }}/{{ sectionsCount() }} {{ store.i18n.sections() }}</ion-title>
      <ion-buttons slot="end">
        @if(hasRole('privileged') || hasRole('contentAdmin')) {
          <ion-button (click)="add()">
            <ion-icon slot="icon-only" src="{{'add-circle' | svgIcon }}" />
          </ion-button>
        }
        @if (menuItemsStore.canOpen('c-sections')) {
          <ion-button id="{{ popupId }}">
            <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
          </ion-button>
          <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true"
            [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
            <ng-template>
              <ion-content><okr-menu [menuName]="'c-sections'" /></ion-content>
            </ng-template>
          </ion-popover>
        }
      </ion-buttons>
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
      (tagChanged)="onTagSelected($event)" [tags]="tags()"
      (typeChanged)="onTypeSelected($event)" [types]="types()"
      (stateChanged)="onStateSelected($event)" [states]="states()"
     />

    <!-- list header -->
    <ion-toolbar color="primary">
      <ion-item color="primary" lines="none">
        <ion-grid>
          <ion-row>
            <ion-col size="4" class="ion-hide-md-down clickable" (click)="setSort('id')">
              <ion-label><strong>{{ store.i18n.key() }}{{ sortIcon('id') }}</strong></ion-label>
            </ion-col>
            <ion-col size="6" size-md="4" class="clickable" (click)="setSort('name')">
              <ion-label><strong>{{ store.i18n.name() }}{{ sortIcon('name') }}</strong></ion-label>
            </ion-col>
            <ion-col size="6" size-md="4" class="clickable" (click)="setSort('type')">
                <ion-label><strong>{{ store.i18n.type() }}{{ sortIcon('type') }}</strong></ion-label>
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-item>
    </ion-toolbar>
  </ion-header>

  <okr-error-banner [message]="store.errorMessage()" (dismiss)="store.clearError()" />

  <!-- Data -->
  <ion-content #content>
    @if(isLoading()) {
      <okr-list-skeleton [rows]="6" />
    } @else {
      @if (filteredSections().length === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-list lines="inset">
          @for(section of filteredSections(); track section.okey) {
            <ion-item (click)="showActions(section)">
              <ion-label class="ion-hide-md-down">{{ section.okey }}</ion-label>
              <ion-label>{{ section.name }}</ion-label>
              <ion-label>{{ section.type }}</ion-label>
            </ion-item>
          }
        </ion-list>
      }
    }
  </ion-content>
  `
})
export class SectionAllList {
  protected store = inject(SectionStore);
  private actionSheetController = inject(ActionSheetController);
  private sectionImageService = inject(SectionImageService);
  private alertService = inject(AlertService);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly popupId = contextMenuId('c_sections');

  // filters
  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected selectedTag = linkedSignal(() => this.store.selectedTag());
  protected selectedType = linkedSignal(() => this.store.selectedCategory());

  // sort state
  private sortField = signal<SectionSortField>('id');
  private sortAsc   = signal(true);

  // fields
  protected filteredSections = computed(() => {
    const list = this.store.filteredSections() ?? [];
    const field = this.sortField();
    const dir   = this.sortAsc() ? 1 : -1;
    return [...list].sort((a, b) => dir * (
      field === 'name' ? (a.name ?? '').localeCompare(b.name ?? '') :
      field === 'type' ? (a.type ?? '').localeCompare(b.type ?? '') :
                         (a.okey ?? '').localeCompare(b.okey ?? '')
    ));
  });
  protected sectionsCount = computed(() => this.store.sections()?.length ?? 0);
  protected selectedSectionsCount = computed(() => this.filteredSections().length);
  protected isLoading = computed(() => this.store.isLoading());
  protected tags = computed(() => this.store.getTags());
  protected types = computed(() => this.store.getTypes());
  private currentUser = computed(() => this.store.currentUser());
  protected readOnly = computed(() => !hasRole('contentAdmin', this.currentUser()));
  protected states = computed(() => this.store.appStore.getCategory('content_state'));

  constructor() {
    this.store.loadList();
  }

  protected sortIcon(field: SectionSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  /******************************** setters (filter/sort) ******************************************* */
  protected setSort(field: SectionSortField): void {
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
    this.store.setSelectedCategory(type);
  }

  protected onStateSelected(state: string): void {
    this.store.setSelectedState(state);
  }

  /******************************** actions ******************************************* */
  /** Handles the «…» context menu `c-sections` (navigate rows are handled by the menu itself). */
  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      case 'add': await this.add(); break;
      case 'exportRaw': await this.store.export('raw'); break;
      default: this.alertService.error(`SectionAllList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a Section. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param section 
   */
  protected async showActions(section: SectionModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, section);
    await this.executeActions(actionSheetOptions, section);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param section 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, section: SectionModel): void {
    if (hasRole('registered', this.currentUser())) {
            actionSheetOptions.buttons.push(createActionSheetButton('section.view', this.store.i18n.view(), 'eye-on'));
            actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), 'cancel'));
    }
    if (!this.readOnly()) {
            actionSheetOptions.buttons.push(createActionSheetButton('section.edit', this.store.i18n.edit(), 'edit'));
      if (sectionSupportsImages(section)) {
        actionSheetOptions.buttons.push(createActionSheetButton('section.upload', this.store.i18n.image_upload_action(), 'cloud-upload'));
      }
    }
    if (hasRole('admin', this.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('section.delete', this.store.i18n.delete(), 'trash'));
    }
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param section 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, section: SectionModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'section.upload':
          await this.uploadImages(section);
          break;
        case 'section.delete':
          await this.store.delete(section, this.readOnly());
          break;
        case 'section.edit':
          await this.store.edit(section, this.readOnly());
          break;
        case 'section.view':
          await this.store.edit(section, true);
          break;
      }
    }
  }

  private async uploadImages(section: SectionModel): Promise<void> {
    const labels: SectionImageUploadLabels = {
      slotLogo: this.store.i18n.image_upload_slot_logo(),
      slotHero: this.store.i18n.image_upload_slot_hero(),
      overwriteTitle: this.store.i18n.image_overwrite_title(),
      overwriteMessage: this.store.i18n.image_overwrite_message(),
      ok: this.store.i18n.ok(),
      cancel: this.store.i18n.cancel(),
      uploadTitle: this.store.i18n.image_upload(),
      actionSheetTitle: this.store.i18n.as_title(),
    };
    const updated = await this.sectionImageService.uploadToSection(section, this.store.tenantId(), labels, this.currentUser());
    if (updated) {
      await this.store.save(updated);
    }
  }

  protected async add(): Promise<void> {
    await this.store.add(this.readOnly());
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
