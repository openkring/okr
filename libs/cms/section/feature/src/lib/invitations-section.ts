
import { CUSTOM_ELEMENTS_SCHEMA, Component, OnInit, PLATFORM_ID, computed, effect, inject, input } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonCard, IonCardContent, IonChip, IonCol, IonGrid, IonLabel, IonRow, ModalController } from '@ionic/angular';

import { InvitationModel, InvitationsConfig, InvitationsSection, InvitationState } from '@okr/shared-models';
import { MoreButton, OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { fill, getAttendanceColor, getAttendanceIcon, hasRole, isPastDate } from '@okr/shared-util-core';
import { createActionSheetButton, createActionSheetDivider, createActionSheetOptions, isBrowser } from '@okr/shared-util-angular';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { I18nService } from '@okr/shared-i18n';
import { CALEVENT_I18N_KEYS } from '@okr/calendar-calevent-util';
import { showCalEventInfo } from '@okr/calendar-calevent-ui';
import { MANDATE_I18N_KEYS } from '@okr/relationship-mandate-util';
import { InvitationSectionStore } from './invitations-section.store';
import { reservedListHeight } from './list-reservation';

@Component({
  selector: 'okr-invitations-section',
  host: { '[class.okr-section-hidden]': '!isVisible()' },
  standalone: true,
  styles: [
    `
      ion-card-content {
        padding: 0px;
      }
      ion-card {
        padding: 0px;
        margin: 0px;
        border: 0px;
        box-shadow: none !important;
      }
      ion-label { font-size: 1em; }
      ion-icon { font-size: 28px; width: 28px; height: 28px; }
      .invitation-text {
        display: block;
        font-size: 0.85em;
        color: var(--ion-color-medium);
        white-space: normal;
      }
      .for-marker { margin: 0 0 0 4px; height: 20px; font-size: 0.8em; vertical-align: middle; }
    `,
  ],
  providers: [InvitationSectionStore], 
  imports: [
    SvgIconPipe, PrettyDatePipe,
    OptionalCardHeader, Spinner, MoreButton,
    IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonLabel, IonChip
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if(isVisible()) {
    <ion-card>
      <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition" [title]="title()" [subTitle]="subTitle()"
        [showInfoButton]="true" [infoLabel]="caleventI18n.info_open()" (infoClicked)="showInfo()" />
      <ion-card-content>
        <div class="list-area" [style.min-height.px]="reservedHeight()">
        @if(isLoading()) {
          <okr-spinner />
        } @else {
          <ion-grid>
            @for(inv of invitations(); track inv.okey) {
              <ion-row (click)="showActions(inv)">
                <ion-col size="1">
                  <ion-icon size="large" src="{{getAttendanceIcon(inv.state) | svgIcon }}" color="{{getColor(inv.state)}}" />
                </ion-col>
                <ion-col size="3">
                    <ion-label>{{ inv.date | prettyDate }}</ion-label>
                </ion-col>
                <ion-col>
                  <ion-label>{{inv.name}}</ion-label>
                  @if(isForGrantor(inv)) {
                    <ion-chip class="for-marker" color="tertiary" [outline]="true">{{ forMarker(inv) }}</ion-chip>
                  }
                  @if(inv.notes) {
                    <ion-label class="invitation-text">{{ inv.notes }}</ion-label>
                  }
                </ion-col>
              </ion-row>
            }
          </ion-grid>
        }
        </div>
        @if(showMoreButton() && !editMode()) {
          <okr-more-button [url]="moreUrl()" [label]="store.i18n.invitation_more_button()" />
        }
      </ion-card-content>
    </ion-card>
    }
  `,
})
export class InvitationsSectionComponent implements OnInit {
  protected store = inject(InvitationSectionStore);
  private readonly platformId = inject(PLATFORM_ID);
  private actionSheetController = inject(ActionSheetController);

  // inputs
  public section = input<InvitationsSection>();
  public editMode = input<boolean>(false);

  // derived values
  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  protected readonly scope = computed(() => this.section()?.name);  // listId = my, all, or calevent key
  protected readonly config = computed(() => this.section()?.properties as InvitationsConfig | undefined);
  protected readonly moreUrl = computed(() => this.config()?.moreUrl ?? '');
  protected readonly showMoreButton = computed(() => this.moreUrl().length > 0);
  protected readonly maxItems = computed(() => this.config()?.maxItems ?? undefined); // undefined = show all invitations
  protected readonly showPastItems = computed(() => this.config()?.showPastItems ?? false);
  protected readonly showUpcomingItems = computed(() => this.config()?.showUpcomingItems ?? true);
  protected readonly invitations = computed(() => {
    switch (this.scope()) {
        case 'my':
            return this.store.myInvitations();
        case 'open':
            return this.store.openInvitations();
        case 'all':
            return this.store.filteredInvitations();
        default: // explicit calevent key given
            return this.store.invitees();
        }
  });
  private currentUser = computed(() => this.store.currentUser());
  protected readOnly = computed(() => !hasRole('eventAdmin', this.currentUser()) && !hasRole('privileged', this.currentUser()));
  // The store's loading state, not a constant — see tasks-section for why.
  protected readonly isLoading = computed(() => this.store.isLoading());
  /**
   * Invitations are rare, so the card only exists when there is something in it. Hidden while
   * loading too — a spinner for a card that then vanishes would be worse than a late appearance.
   * Edit mode always shows it, otherwise an admin could never find the section to configure it.
   * The dashboard collapses the whole grid column via the okr-section-hidden host class.
   */
  protected readonly isVisible = computed(() => this.editMode() || (!this.isLoading() && this.invitations().length > 0));
  protected readonly reservedHeight = reservedListHeight(computed(() => this.section()?.okey), this.maxItems, this.isLoading, computed(() => this.invitations().length));

  // passing constants to the template
  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;
  private modalController = inject(ModalController);

  /** Only the label of the info button — the explainer itself lives in the calevent domain. */
  protected readonly caleventI18n = inject(I18nService).translateAll({ info_open: CALEVENT_I18N_KEYS.info_open });
  /** The Vollmacht labels: the «für {name}» marker and the two answers in the grantor's name (spec 1.180 §5.2). */
  protected readonly mandateI18n = inject(I18nService).translateAll({
    for_marker: MANDATE_I18N_KEYS.for_marker,
    attend_for: MANDATE_I18N_KEYS.attend_for,
    unattend_for: MANDATE_I18N_KEYS.unattend_for,
  });

  /** Opens the shared 'Kalender & Einladungen' explainer. */
  protected async showInfo(): Promise<void> {
    await showCalEventInfo(this.modalController, this.store.appStore.appConfig().appName);
  }

   constructor() {
    effect(() => {
      this.store.setConfig(this.maxItems(), this.showPastItems(), this.showUpcomingItems());
      switch (this.scope()) {
        case 'my':
        case 'open':
            this.store.setScope({ inviteeKey: this.currentUser()?.personKey ?? '' }, true);
            break;
        case 'all':
            this.store.setScope('all', true);
            break;
        default: // explicit calevent key given
            this.store.setScope({ caleventKey: this.scope() ?? '' }, true);
            break;
        }
    });
  }

  ngOnInit(): void {
    if (isBrowser(this.platformId)) {
      // angular component calls render() from ngAfterViewInit() which is too early for fullcalendar in Ionic (should be in ionViewDidLoad())
      // the calendar renders correctly if render() is called after the page is loaded, e.g. by resizing the window.
      // that's what this hack is doing: trigger resize window after 1ms
      setTimeout( () => {
        if (isBrowser(this.platformId)) {
          window.dispatchEvent(new Event('resize'));
        }
      }, 1);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a CalEvent. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param calevent 
   */
  protected async showActions(inv: InvitationModel): Promise<void> {
    // attendance can no longer be changed for past events
    if (this.editMode() || isPastDate(inv.date)) return;
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, inv, await this.store.isAnswerable(inv));
    await this.executeActions(actionSheetOptions, inv);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param inv 
   * @param answerable from store.isAnswerable: false hides An-/Abmeldung
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, inv: InvitationModel, answerable: boolean): void {
    if (hasRole('registered', this.currentUser())) {
      // only the invitee may answer; on the 'all' scope the rows of other people are read-only,
      // and a locked invitation (or one whose event was cancelled, locked or is over) is nobody's
      // to answer any more
      if (this.isForGrantor(inv) && answerable) {
        // a grantor's invitation: the full checks (Vollmacht re-read included) run again when the answer is chosen
        const name = inv.inviteeFirstName;
        if (inv.state !== 'accepted') {
          actionSheetOptions.buttons.push(createActionSheetButton('invitation.subscribeFor', fill(this.mandateI18n.attend_for(), { name }), this.imgixBaseUrl, 'checkbox-circle'));
        }
        if (inv.state !== 'declined') {
          actionSheetOptions.buttons.push(createActionSheetButton('invitation.unsubscribeFor', fill(this.mandateI18n.unattend_for(), { name }), this.imgixBaseUrl, 'cancel'));
        }
      }
      if (inv.inviteeKey === this.currentUser()?.personKey && answerable) {
        if (inv.state !== 'accepted') {
          actionSheetOptions.buttons.push(createActionSheetButton('invitation.subscribe', this.store.i18n.invitation_subscribe(), this.imgixBaseUrl, 'checkbox-circle'));
        }
        if (inv.state !== 'declined') {
          actionSheetOptions.buttons.push(createActionSheetButton('invitation.unsubscribe', this.store.i18n.invitation_unsubscribe(), this.imgixBaseUrl, 'cancel'));
        }
      }
      if (actionSheetOptions.buttons.length > 0) actionSheetOptions.buttons.push(createActionSheetDivider());
      actionSheetOptions.buttons.push(createActionSheetButton('invitation.openCalevent', this.store.i18n.invitation_open_calevent(), this.imgixBaseUrl, 'calendar-number'));
      actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
      if (actionSheetOptions.buttons.length === 1) { // only cancel button
        actionSheetOptions.buttons = [];
      }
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
        case 'invitation.openCalevent':
          await this.store.openCalevent(invitation);
          break;
      }
    }
  }

  /** A grantor's invitation in the 'my' / 'open' scope: someone else's, which I may answer under a Vollmacht. */
  protected isForGrantor(inv: InvitationModel): boolean {
    const scope = this.scope();
    return (scope === 'my' || scope === 'open') && this.store.isGrantorInvitation(inv);
  }

  protected forMarker(inv: InvitationModel): string {
    return fill(this.mandateI18n.for_marker(), { name: inv.inviteeFirstName });
  }

  protected getAttendanceIcon(state: InvitationState): string {
    return getAttendanceIcon(state);
  }

  protected getColor(state: InvitationState): string {
    return getAttendanceColor(state);
  }

}
