import { AsyncPipe } from '@angular/common';
import { Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonChip, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar, ModalController } from '@ionic/angular';
import { RoleName, InvitationModel } from '@okr/shared-models';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetDivider, createActionSheetOptions, error } from '@okr/shared-util-angular';
import { fill, getItemLabel, getYearList, hasRole, contextMenuId } from '@okr/shared-util-core';
import { I18nService, TranslatePipe } from '@okr/shared-i18n';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { AvatarDisplay } from '@okr/avatar-ui';

import { CALEVENT_I18N_KEYS } from '@okr/calendar-calevent-util';
import { showCalEventInfo } from '@okr/calendar-calevent-ui';

import { createPersonAvatar, isOwnInvitation } from '@okr/relationship-invitation-util';
import { MANDATE_I18N_KEYS } from '@okr/relationship-mandate-util';
import { InvitationStore } from './invitation.store';

type InvitationSortField = 'date' | 'name' | 'invitee' | 'inviter' | 'state';

@Component({
  selector: 'okr-invitation-list',
  standalone: true,
  imports: [
    AsyncPipe, SvgIconPipe, PrettyDatePipe, TranslatePipe,
    EmptyList, ListFilter, AvatarDisplay, Menu,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonLabel, IonContent, IonItem, IonList, IonPopover, IonChip
  ],
  providers: [InvitationStore],
  styles: [`.clickable { cursor: pointer; user-select: none; }`, `.for-marker { margin: 0 0 0 4px; height: 22px; font-size: 0.8em; }`],
  template: `
  <ion-header>
    <!-- title and actions -->
    <ion-toolbar color="secondary">
      <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
      <ion-title>{{ store.i18n.invitations() }}</ion-title>
      <ion-buttons slot="end">
        <ion-button (click)="showInfo()" [title]="caleventI18n.info_open()">
          <ion-icon slot="icon-only" src="{{'info-circle' | svgIcon }}" />
        </ion-button>
        @if(hasRole('privileged') || hasRole('resourceAdmin')) {
          <ion-buttons slot="end">
            @if (menuItemsStore.canOpen(contextMenuName())) {
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"  (ionPopoverDidDismiss)="onPopoverDismiss($event)" >
                <ng-template>
                  <ion-content>
                    <okr-menu [menuName]="contextMenuName()" [toggleStates]="{ togglePast: showPast() }"/>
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
        (stateChanged)="onStateSelected($event)" [states]="states()"
    />

    <!-- list header -->
    <ion-toolbar color="primary">
      <ion-item lines="none" color="primary">
        <ion-label class="clickable" (click)="setSort('date')"><strong>{{ store.i18n.date() }}{{ sortIcon('date') }}</strong></ion-label>
        <ion-label class="ion-hide-md-down clickable" (click)="setSort('name')"><strong>{{ store.i18n.name() }}{{ sortIcon('name') }}</strong></ion-label>
        <ion-label class="clickable" (click)="setSort('invitee')"><strong>{{ store.i18n.invitee() }}{{ sortIcon('invitee') }}</strong></ion-label>
        <ion-label class="ion-hide-lg-down clickable" (click)="setSort('inviter')"><strong>{{ store.i18n.inviter() }}{{ sortIcon('inviter') }}</strong></ion-label>
        <ion-label class="ion-hide-md-down clickable" (click)="setSort('state')"><strong>{{ store.i18n.state() }}{{ sortIcon('state') }}</strong></ion-label>
      </ion-item>
    </ion-toolbar>
  </ion-header>

  <!-- list data -->
  <ion-content #content>
    @if(selectedInvitationsCount() === 0) {
      <okr-empty-list [message]="store.i18n.empty()" />
    } @else {
      <ion-list lines="inset">
        @for(invitation of filteredInvitations(); track $index) {
          <ion-item (click)="showActions(invitation)" detail="false">
            <ion-label >{{invitation.date | prettyDate}}</ion-label>
            <ion-label class="ion-hide-md-down">{{invitation.name}}</ion-label>
            <ion-label>
              <okr-avatar-display [avatars]="[getAvatar(invitation.inviteeKey, invitation.inviteeFirstName, invitation.inviteeLastName)]" />
              @if(isForGrantor(invitation)) {
                <ion-chip class="for-marker" color="tertiary" [outline]="true">{{ forMarker(invitation) }}</ion-chip>
              }
            </ion-label>
            <ion-label class="ion-hide-lg-down"><okr-avatar-display [avatars]="[getAvatar(invitation.inviterKey, invitation.inviterFirstName, invitation.inviterLastName)]" /></ion-label>
            <ion-label class="ion-hide-md-down">{{ stateLabel(invitation.state) | translate | async }}</ion-label>
          </ion-item>
        }
      </ion-list>
    }
  </ion-content>
    `
})
export class InvitationList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly popupId = contextMenuId('c_invitations');
  protected readonly store = inject(InvitationStore);
  private actionSheetController = inject(ActionSheetController);
  private modalController = inject(ModalController);

  /** Only the label of the info button — the explainer itself lives in the calevent domain. */
  protected readonly caleventI18n = inject(I18nService).translateAll({ info_open: CALEVENT_I18N_KEYS.info_open });
  /** The Vollmacht labels: the «für {name}» marker and the two answers in the grantor's name (spec 1.180 §5.2). */
  protected readonly mandateI18n = inject(I18nService).translateAll({
    for_marker: MANDATE_I18N_KEYS.for_marker,
    attend_for: MANDATE_I18N_KEYS.attend_for,
    unattend_for: MANDATE_I18N_KEYS.unattend_for,
  });

  // inputs
  public listId = input.required<string>(); // my, all, or calevent key
  public contextMenuName = input.required<string>();
 // public showOnlyCurrent = input<boolean>(true);

  // filters
  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected selectedTag = linkedSignal(() => this.store.selectedTag());
  protected selectedState = linkedSignal(() => this.store.selectedState());
  
  /** Whether past invitations are shown. Toggled via the context-menu 'togglePast' action. */
  protected showPast = signal(false);

  // sort state (default: newest date first, oldest at the bottom)
  private sortField = signal<InvitationSortField>('date');
  private sortAsc   = signal(false);

  // data
  protected filteredInvitations = computed(() => {
    const list = this.store.filteredInvitations() ?? [];
    const field = this.sortField();
    const dir   = this.sortAsc() ? 1 : -1;
    const invitee = (i: InvitationModel) => `${i.inviteeLastName ?? ''} ${i.inviteeFirstName ?? ''}`;
    const inviter = (i: InvitationModel) => `${i.inviterLastName ?? ''} ${i.inviterFirstName ?? ''}`;
    return [...list].sort((a, b) => dir * (
      field === 'name'    ? (a.name ?? '').localeCompare(b.name ?? '') :
      field === 'invitee' ? invitee(a).localeCompare(invitee(b)) :
      field === 'inviter' ? inviter(a).localeCompare(inviter(b)) :
      field === 'state'   ? (a.state ?? '').localeCompare(b.state ?? '') :
                            (a.date ?? '').localeCompare(b.date ?? '')
    ));
  });
  protected selectedInvitationsCount = computed(() => this.filteredInvitations().length);
  protected isLoading = computed(() => this.store.isLoading());
  protected tags = computed(() => this.store.getTags());
  protected states = computed(() => this.store.appStore.getCategory('invitation_state'));
  protected currentUser = computed(() => this.store.appStore.currentUser());
  protected readOnly = computed(() => !hasRole('resourceAdmin', this.currentUser()));

  protected years = getYearList();
  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    effect(() => {
      const showOnlyCurrent = !this.showPast();
      if (this.listId() === 'my') {
        this.store.setScope({ inviteeKey: this.currentUser()?.personKey ?? '' }, showOnlyCurrent);
      } else if (this.listId() === 'all') {
        this.store.setScope('all', showOnlyCurrent);
      } else { // explicit calevent key given
        this.store.setScope({ caleventKey: this.listId() }, showOnlyCurrent);
      }
    })
  }

  protected sortIcon(field: InvitationSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  /******************************** setters (filter/sort) ******************************************* */
  protected setSort(field: InvitationSortField): void {
    this.sortAsc.set(this.sortField() === field ? !this.sortAsc() : true);
    this.sortField.set(field);
  }

  protected onSearchtermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected onTagSelected(tag: string): void {
    this.store.setSelectedTag(tag);
  }

  protected onStateSelected(state: string): void {
    this.store.setSelectedState(state);
  }

  /******************************* actions *************************************** */
  /** Opens the shared 'Kalender & Einladungen' explainer. */
  protected async showInfo(): Promise<void> {
    await showCalEventInfo(this.modalController, this.store.appStore.appConfig().appName);
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch(selectedMethod) {
      case 'togglePast': this.showPast.update(v => !v); break;
      case 'exportRaw': await this.store.export("raw"); break;
      default: error(undefined, `InvitationList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a Invitation. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param invitation 
   */
  protected async showActions(invitation: InvitationModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    const answerable = isOwnInvitation(invitation, this.currentUser()?.personKey) && await this.store.isAnswerable(invitation);
    // a grantor's invitation: the full checks (Vollmacht re-read included) run again when the answer is chosen
    const answerableFor = !answerable && this.isForGrantor(invitation) && await this.store.isAnswerable(invitation);
    this.addActionSheetButtons(actionSheetOptions, invitation, answerable, answerableFor);
    await this.executeActions(actionSheetOptions, invitation);
  }

  protected stateLabel(state: string): string {
    return getItemLabel(this.states(), state);
  }

  /** A grantor's invitation in the 'my' list: someone else's, which I may answer under a Vollmacht. */
  protected isForGrantor(invitation: InvitationModel): boolean {
    return this.listId() === 'my' && !isOwnInvitation(invitation, this.currentUser()?.personKey) && this.store.isGrantorInvitation(invitation);
  }

  protected forMarker(invitation: InvitationModel): string {
    return fill(this.mandateI18n.for_marker(), { name: invitation.inviteeFirstName });
  }

  protected getAvatar(key: string, name1: string, name2: string) {
    return createPersonAvatar(key, name1, name2);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param actionSheetOptions
   * @param invitation
   * @param answerable the user's own invitation, and it can still be answered
   * @param answerableFor a grantor's invitation (Vollmacht), and it can still be answered
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, invitation: InvitationModel, answerable: boolean, answerableFor: boolean): void {
    if (answerableFor) {
      const name = invitation.inviteeFirstName;
      if (invitation.state !== 'accepted') {
        actionSheetOptions.buttons.push(createActionSheetButton('invitation.subscribeFor', fill(this.mandateI18n.attend_for(), { name }), this.imgixBaseUrl, 'checkbox-circle'));
      }
      if (invitation.state !== 'declined') {
        actionSheetOptions.buttons.push(createActionSheetButton('invitation.unsubscribeFor', fill(this.mandateI18n.unattend_for(), { name }), this.imgixBaseUrl, 'cancel'));
      }
      actionSheetOptions.buttons.push(createActionSheetDivider());
    }
    if (answerable) {
      if (invitation.state !== 'accepted') {
        actionSheetOptions.buttons.push(createActionSheetButton('invitation.subscribe', this.store.i18n.subscribe(), this.imgixBaseUrl, 'checkbox-circle'));
      }
      if (invitation.state !== 'declined') {
        actionSheetOptions.buttons.push(createActionSheetButton('invitation.unsubscribe', this.store.i18n.unsubscribe(), this.imgixBaseUrl, 'cancel'));
      }
      actionSheetOptions.buttons.push(createActionSheetDivider());
    }
    // edit and view open the same modal — offer the one the user's permissions allow, never both
    if (this.readOnly()) {
      actionSheetOptions.buttons.push(createActionSheetButton('invitation.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    } else {
      actionSheetOptions.buttons.push(createActionSheetButton('invitation.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (hasRole('admin', this.store.appStore.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('invitation.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param invitation 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, invitation: InvitationModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'invitation.subscribe':
          await this.store.changeState(invitation, 'accepted');
          break;
        case 'invitation.unsubscribe':
          await this.store.changeState(invitation, 'declined');
          break;
        case 'invitation.subscribeFor':
          await this.store.answerFor(invitation, 'accepted');
          break;
        case 'invitation.unsubscribeFor':
          await this.store.answerFor(invitation, 'declined');
          break;
        case 'invitation.delete':
          await this.store.delete(invitation, !this.hasRole('admin'));
          break;
        case 'invitation.edit':
          await this.store.edit(invitation, this.readOnly());
          break;
        case 'invitation.view':
          await this.store.edit(invitation, true);
          break;
      }
    }
  }

  /******************************* helpers *************************************** */
  protected hasRole(role?: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  } 
}
