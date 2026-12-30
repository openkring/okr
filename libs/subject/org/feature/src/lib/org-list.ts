import { Component, computed, inject, input, signal } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonAvatar, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar } from '@ionic/angular';

import { OrgModel, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner, ImgDirective } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { hasRole, contextMenuId } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { AvatarPipe } from '@okr/avatar-ui';
import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { resolveVcardCapability, VCARD_I18N_KEYS, VcardI18n } from '@okr/vcard-util';

import { OrgStore } from './org.store';

type OrgSortField = 'name' | 'phone' | 'email';


@Component({
  selector: 'okr-org-list',
  standalone: true,
  imports: [
    ImgDirective, AvatarPipe, SvgIconPipe,
    Spinner, EmptyList, Menu, ListFilter,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonGrid, IonRow, IonCol, IonLabel, IonContent, IonItem, IonPopover,
    IonAvatar, IonList
  ],
  providers: [OrgStore],
  styles: [`
    ion-avatar { width: 30px; height: 30px; background-color: var(--ion-color-light); }
    .clickable { cursor: pointer; user-select: none; }
  `],
  template: `
  <ion-header>
    <!-- title and actions -->
    <ion-toolbar color="secondary">
      <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
      <ion-title class="ion-hide-sm-down">{{ selectedOrgsCount()}}/{{orgsCount()}} {{ store.i18n.orgs() }}</ion-title>
      <ion-title class="ion-hide-sm-up">{{ selectedOrgsCount()}} {{ store.i18n.orgs() }}</ion-title>
      @if(hasRole('privileged') || hasRole('memberAdmin')) {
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

    <!-- search and filters -->
    <okr-list-filter
      (searchTermChanged)="onSearchtermChange($event)"
      (tagChanged)="onTagSelected($event)" [tags]="tags()" [hideTagsOnMobile]="true"
      (typeChanged)="onTypeSelected($event)" [types]="types()"
    />

    <!-- list header -->
    <ion-toolbar color="primary" class="ion-hide-sm-down">
      <ion-grid>
        <ion-row>
          <ion-col size="5" class="clickable" (click)="setSort('name')">
            <ion-label><strong>{{ store.i18n.name() }}{{ sortIcon('name') }}</strong></ion-label>
          </ion-col>
          <ion-col size="3" class="clickable" (click)="setSort('phone')">
              <ion-label><strong>{{ store.i18n.phone() }}{{ sortIcon('phone') }}</strong></ion-label>
          </ion-col>
          <ion-col size="4" class="clickable" (click)="setSort('email')">
            <ion-label><strong>{{ store.i18n.email() }}{{ sortIcon('email') }}</strong></ion-label>
          </ion-col>
        </ion-row>
      </ion-grid>
    </ion-toolbar>
  </ion-header>

  <!-- list data -->
  <ion-content #content>
    @if(isLoading()) {
      <okr-spinner />
    } @else {
      @if(selectedOrgsCount() === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-list lines="inset">
          @for(org of filteredOrgs(); track $index) {
            <ion-item (click)="showActions(org)">
              <ion-avatar slot="start">
                <img okrImg src="{{ 'org.' + org.okey | avatar:'org' }}" alt="Avatar Logo" />
              </ion-avatar>
              <ion-label>{{org.name}}</ion-label>      
              <ion-label class="ion-hide-sm-down">
                @if(favPhone(org); as phone) {
                  <a href="{{phone}}" style="text-decoration:none;">
                    <span>{{phone}}</span>
                  </a>
                }
              </ion-label>
              <ion-label class="ion-hide-sm-down">
                @if(favEmail(org); as email) {
                  <a href="{{email}}" style="text-decoration:none;">
                    <span>{{email}}</span>
                  </a>
                }
              </ion-label>
              <ion-buttons slot="end" class="ion-hide-sm-up">
                <ion-button>
                  <ion-icon src="{{'tel' | svgIcon }}" slot="start" color="primary" />
                </ion-button>
                <ion-button>
                  <ion-icon src="{{'email' | svgIcon }}" slot="icon-only" color="primary"/>
                </ion-button>
              </ion-buttons> 
            </ion-item>
          }
        </ion-list>
      }
    }
  </ion-content>
    `
})
export class OrgList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly popupId = contextMenuId('c_orgs');
  protected readonly store = inject(OrgStore);
  private actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);

  // inputs
  public listId = input.required<string>();
  public contextMenuName = input.required<string>();

  // derived signals
  // sort state
  private sortField = signal<OrgSortField>('name');
  private sortAsc   = signal(true);

  protected filteredOrgs = computed(() => {
    const list = this.store.filteredOrgs() ?? [];
    const field = this.sortField();
    const dir   = this.sortAsc() ? 1 : -1;
    return [...list].sort((a, b) => dir * (
      field === 'phone' ? this.favPhone(a).localeCompare(this.favPhone(b)) :
      field === 'email' ? this.favEmail(a).localeCompare(this.favEmail(b)) :
                          (a.name ?? '').localeCompare(b.name ?? '')
    ));
  });
  protected orgsCount = computed(() => this.store.orgsCount());
  protected selectedOrgsCount = computed(() => this.filteredOrgs().length);
  protected isLoading = computed(() => this.store.isLoading());
  protected tags = computed(() => this.store.appStore.hiddenFields('org').has('tags') ? '' : this.store.tags());
  protected types = computed(() => this.store.types());
  protected currentUser = computed(() => this.store.appStore.currentUser());
  protected readOnly = computed(() => !hasRole('memberAdmin', this.currentUser()));

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  // contact data from the address-directory projection (spec 1.19 Phase 4)
  protected favEmail(org: OrgModel): string {
    return this.store.appStore.getDirectoryEntry(`org.${org.okey}`)?.favEmail ?? '';
  }

  protected favPhone(org: OrgModel): string {
    return this.store.appStore.getDirectoryEntry(`org.${org.okey}`)?.favPhone ?? '';
  }
  protected readonly vcardI18n = inject(I18nService).translateAll(VCARD_I18N_KEYS) as VcardI18n;

  protected sortIcon(field: OrgSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  /******************************** setters (filter/sort) ******************************************* */
  protected setSort(field: OrgSortField): void {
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

  /******************************** actions ******************************************* */
  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      case 'add': await this.store.add(this.readOnly()); break;
      case 'exportAddresses': await this.store.export("addresses"); break;
      case 'exportRaw': await this.store.export("raw_orgs"); break;
      case 'copyEmailAddresses': await this.store.copyEmailAddresses(); break;
      case 'dateAnalysis': await this.store.dateAnalysis(); break;
      case 'commCenter': await this.store.openCommCenter(); break;
      default: this.alertService.error(`OrgList.call: unknown method ${selectedMethod}`);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on an Organization. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param org 
   */
  protected async showActions(org: OrgModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, org);
    await this.executeActions(actionSheetOptions, org);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions:
   * admins may edit and delete, memberAdmins may edit, everyone else may view; the
   * vCard export is offered to anyone whose role allows a single-record export (spec 17).
   * @param org
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, org: OrgModel): void {
    if (this.hasRole('memberAdmin')) {
      actionSheetOptions.buttons.push(createActionSheetButton('as_edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
      if (this.hasRole('admin')) {
        actionSheetOptions.buttons.push(createActionSheetButton('as_delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
      }
    } else {
      actionSheetOptions.buttons.push(createActionSheetButton('as_view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    }
    if (resolveVcardCapability(this.store.currentUser()?.roles, 1).allowed) {
      actionSheetOptions.buttons.push(createActionSheetButton('as_vcard', this.vcardI18n.action_label(), this.imgixBaseUrl, 'download'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param org 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, org: OrgModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'as_delete':
          await this.store.delete(org, this.readOnly());
          break;
        case 'as_edit':
          await this.store.edit(org, this.readOnly());
          break;
        case 'as_view':
          await this.store.edit(org, true);
          break;
        case 'as_vcard':
          await this.store.exportVcard(org);
          break;
      }
    }
  }

  /******************************** helpers ******************************************* */
  protected hasRole(role?: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }
}
