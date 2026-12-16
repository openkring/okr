import { Component, computed, effect, inject, input, output } from "@angular/core";
import { ActionSheetButton, ActionSheetController, ActionSheetOptions, IonAccordion, IonButton, IonIcon, IonItem, IonLabel, IonList } from "@ionic/angular";

import { AddressModel, PrivacySettings } from "@okr/shared-models";
import { PrettyDatePipe, SvgIconPipe } from "@okr/shared-pipes";
import { EmptyList } from "@okr/shared-ui";
import { createActionSheetButton, createActionSheetDivider, createActionSheetOptions } from "@okr/shared-util-angular";
import { coerceBoolean, DateFormat, getCategoryIcon, getTodayStr, hasRole, isVisibleToUser, residenceStatus } from "@okr/shared-util-core";

import { FavoriteColorPipe, FormatAddressPipe, moveActionKind, residenceDateLabel, SubjectChange } from "@okr/subject-address-util";

import { AddressStore } from "./addresses.store";

@Component({
  selector: 'okr-addresses-accordion',
  standalone: true,
  imports: [ 
    FavoriteColorPipe, FormatAddressPipe, PrettyDatePipe, SvgIconPipe,
    EmptyList,
    IonAccordion, IonItem, IonLabel, IonButton, IonIcon, IonList
  ],
  styles: [`
    /* header actions take the header's text colour (contrast of its [color]), not a fixed secondary */
    ion-item[slot="header"] ion-button { --color: currentColor; }
    ion-icon {
      padding-right: 5px;
    }
  `],
  providers: [AddressStore],
  template: `
  <ion-accordion toggle-icon-slot="start" value="addresses">
    <ion-item slot="header" [color]="color()">
        <ion-label>{{ title() }}</ion-label>
        @if(canSeeHistory()) {
          <ion-button fill="clear" size="default" [attr.aria-label]="store.i18n.history_title()" (click)="showHistory($event)">
            <ion-icon slot="icon-only" src="{{ 'archive' | svgIcon }}" />
          </ion-button>
        }
        @if(!isReadOnly()) {
          <ion-button fill="clear" (click)="add()" size="default">
            <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}" />
          </ion-button>
        }
    </ion-item>
    <div slot="content">
      @if(intro(); as intro) {
        <ion-item lines="none">
          <ion-label>{{ intro }}</ion-label>
        </ion-item>
      }  
      @if(addresses().length === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-list lines="inset">
          @for(address of addresses(); track $index) {
            @if(isVisibleToUser(address)) {
              <ion-item (click)="showActions(address)">
                <ion-label>
                  @if(store.readsVault()) {
                    <ion-icon src="{{ 'star' | svgIcon }}" color="{{ address.isFavorite | favoriteColor }}" />
                  }
                  @if(address.isCc) {
                    <ion-icon src="{{ 'cc-circle' | svgIcon }}" />
                  }
                  @if(address.isValidated) {
                    <ion-icon src="{{ 'shield' | svgIcon }}" />
                  }
                  <ion-icon [src]="getChannelIcon(address.addressChannel) | svgIcon" />
                  <span class="ion-hide-md-down"> {{ getAddressUsage(address) }}</span>
                  {{ address | formatAddress }}
                  @if(dateLabel(address); as label) {
                    — {{ label.kind === 'from' ? store.i18n.move_from() : store.i18n.move_until() }} {{ label.date | prettyDate }}
                  }
                </ion-label>
                @if((address.addressChannel === 'bankaccount' || address.addressChannel === 'twint') && address.url) {
                  <ion-icon slot="end" src="{{ 'qrcode' | svgIcon }}" />
                }
              </ion-item>
            }
          }
        </ion-list>
      }
    </div>
  </ion-accordion>
  `,
})
export class AddressesAccordion {
  protected readonly store = inject(AddressStore);
  private readonly actionSheetController = inject(ActionSheetController);

  // inputs
  public parentKey = input.required<string>(); // modelType.key of the parent model of the addresses person or org
  public intro = input<string>(); // description shown in the accordion header
  public readOnly = input<boolean>(true);
  public color = input('primary'); // color of the accordion
  public label = input<string | undefined>(); // label of the accordion
  public readonly priv = input.required<PrivacySettings>();

  /** «Daten extrahieren» changed the person or organisation itself: an open edit form applies it (applySubjectChange) */
  public readonly subjectChanged = output<SubjectChange>();

  // coerced boolean inputs
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  /**
   * Whether the ActionSheet may offer edit/delete instead of view-only.
   *
   * Two conditions, both necessary:
   * - the view is editable at all (`readOnly` = false — e.g. the own profile, or a
   *   person/org detail page opened with edit rights);
   * - the user reads the RAW address vault (owner, privileged, memberAdmin — see
   *   readsAddressVault). Everyone else is served materialized `address-directory`
   *   entries (spec 1.19 Phase 4), which carry only the registered-visible fields:
   *   saving one back would wipe every field the projection omits, so those must
   *   stay strictly view-only regardless of the readOnly input.
   *
   * Notably this restores edit/delete for a plain member on their OWN addresses —
   * the previous memberAdmin/admin role check locked owners out of their own vault
   * while the "+" button still let them create addresses.
   */
  protected canModify = computed(() => !this.isReadOnly() && this.store.readsVault());

  /**
   * Postal rows take the move actions instead of edit/delete (spec 1.164 §6.1) — and only for the
   * owner, privileged and memberAdmin (canWritePostal), the same gate as the rules and the callables.
   */
  protected canModifyPostal = computed(() => this.canModify() && this.store.canWritePostal());

  /** «Alle Adressen» (spec 1.164 §6.6): privileged — an admin counts as privileged, as in the rules' isPrivileged */
  protected canSeeHistory = computed(() => hasRole('privileged', this.currentUser()));

  // signals
  protected addresses = computed(() => this.store.accordionAddresses());
  private currentUser = computed(() => this.store.currentUser());

  // derived
  protected title = computed(() => this.label() ?? this.store.i18n.addresses());

  // passing constants
  private imgixBaseUrl = this.store.imgixBaseUrl();

  constructor() {
    effect(() => {
      this.store.setParentKey(this.parentKey());
    });
  }

  protected getChannelIcon(addressChannel: string): string {
    return getCategoryIcon(this.store.getChannels(), addressChannel);
  }

  protected getAddressUsage(address: AddressModel): string {
    if (address.addressUsage === 'custom') return address.addressUsageLabel;
    switch (address.addressUsage) {
      case 'home':   return this.store.i18n.usage_home_label();
      case 'work':   return this.store.i18n.usage_work_label();
      case 'mobile': return this.store.i18n.usage_mobile_label();
      default:       return address.addressUsage;
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on an address. Only actions are shown, the user has permission for.
   * After user selected an action this action is executed.
   * @param address 
   */
  protected async showActions(address: AddressModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, address);
    await this.executeActions(actionSheetOptions, address);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param address 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, address: AddressModel): void {
    // on address
    actionSheetOptions.buttons.push(createActionSheetDivider());
    if (address.addressChannel === 'postal') {
      this.addPostalButtons(actionSheetOptions, address);
    } else if (this.canModify()) {
      actionSheetOptions.buttons.push(createActionSheetButton('edit', this.store.i18n.update_label(), this.imgixBaseUrl, 'edit'));
      actionSheetOptions.buttons.push(createActionSheetButton('delete', this.store.i18n.delete_label(), this.imgixBaseUrl, 'trash'));
    } else {
      actionSheetOptions.buttons.push(createActionSheetButton('view', this.store.i18n.view_label(), this.imgixBaseUrl, 'eye-on'));
    }
    actionSheetOptions.buttons.push(createActionSheetDivider());
  
    // with address (usage)
    // Copy from the synchronous tap handler (not the post-dismiss switch) so the user gesture
    // survives — iOS Safari rejects every clipboard write once the ActionSheet has dismissed (SCS-J9).
    const copyButton = createActionSheetButton('copy', this.store.i18n.copy_label(), this.imgixBaseUrl, 'copy');
    copyButton.handler = () => { void this.store.copy(address); };
    actionSheetOptions.buttons.push(copyButton);
    switch(address.addressChannel) {
      case 'bankaccount':
        if (address.url) {
          actionSheetOptions.buttons.push(this.createFileViewButton('iban.view', this.store.i18n.view_iban(), address));
        } else if (!this.isReadOnly()) {
          actionSheetOptions.buttons.push(createActionSheetButton('iban.generateQr', this.store.i18n.generate_qrezs(), this.imgixBaseUrl, 'qrcode'));
        }
        break;
      case 'email':
        actionSheetOptions.buttons.push(createActionSheetButton('email.send', this.store.i18n.send_email_label(), this.imgixBaseUrl, 'email'));
        break;
      case 'phone':
        actionSheetOptions.buttons.push(createActionSheetButton('phone.call', this.store.i18n.call_phone(), this.imgixBaseUrl, 'tel'));
        break;
      case 'postal':
        actionSheetOptions.buttons.push(createActionSheetButton('postal.view', this.store.i18n.view_postal(), this.imgixBaseUrl, 'location'));
        break;
     case 'twint':
        if (address.url) {
          actionSheetOptions.buttons.push(this.createFileViewButton('file.view', this.store.i18n.view_file(), address));
        } else if (!this.isReadOnly()) {
          actionSheetOptions.buttons.push(createActionSheetButton('file.upload', this.store.i18n.upload_file(), this.imgixBaseUrl, 'qrcode'));
        }
        break;
      case 'web': {
        // Open the link from the synchronous tap handler (not the post-dismiss switch) so the
        // user gesture survives — Safari blocks window.open once the ActionSheet has dismissed.
        const webButton = createActionSheetButton('web.open', this.store.i18n.open_web(), this.imgixBaseUrl, 'link');
        webButton.handler = () => { this.store.openWeb(address); };
        actionSheetOptions.buttons.push(webButton);
        if (this.store.canExtractWeb(address)) {
          actionSheetOptions.buttons.push(createActionSheetButton('web.extract', this.store.i18n.extract_web(), this.imgixBaseUrl, 'sparkles'));
        }
        break;
      }
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel-circle'));
    if (actionSheetOptions.buttons.length === 1) { // only cancel button
      actionSheetOptions.buttons = [];
    }
  }

  /** current row: move, correct, remove; announced row: edit or cancel the move; otherwise view only */
  private addPostalButtons(actionSheetOptions: ActionSheetOptions, address: AddressModel): void {
    if (!this.canModifyPostal()) {
      actionSheetOptions.buttons.push(createActionSheetButton('view', this.store.i18n.view_label(), this.imgixBaseUrl, 'eye-on'));
      return;
    }
    if (residenceStatus(address) === 'future') {
      actionSheetOptions.buttons.push(createActionSheetButton('postal.editMove', this.store.i18n.move_edit(), this.imgixBaseUrl, 'calendar'));
      actionSheetOptions.buttons.push(createActionSheetButton('postal.cancelMove', this.store.i18n.move_cancel(), this.imgixBaseUrl, 'cancel'));
      return;
    }
    // a row that already ends (its successor is announced) is not moved again: the successor is edited on its own row
    if (!address.validTo) {
      actionSheetOptions.buttons.push(createActionSheetButton('postal.move', this.getMoveLabel(), this.imgixBaseUrl, 'home'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('postal.correct', this.store.i18n.move_correct(), this.imgixBaseUrl, 'edit'));
    actionSheetOptions.buttons.push(createActionSheetButton('delete', this.store.i18n.move_remove(), this.imgixBaseUrl, 'trash'));
  }

  /** «Ich ziehe um» on the own address, «Wir ziehen um» on an org, «Umzug erfassen» on someone else's */
  private getMoveLabel(): string {
    switch (moveActionKind(this.currentUser(), this.parentKey())) {
      case 'own': return this.store.i18n.move_own();
      case 'org': return this.store.i18n.move_org();
      default: return this.store.i18n.move_other();
    }
  }

  /**
   * Button that opens the file stored on the address (QR-bill PDF, TWINT image). The URL is opened
   * from the synchronous tap handler (not the post-dismiss switch) so the user gesture survives —
   * iOS/iPadOS Safari blocks window.open once the ActionSheet has dismissed.
   */
  private createFileViewButton(action: string, label: string, address: AddressModel): ActionSheetButton {
    const button = createActionSheetButton(action, label, this.imgixBaseUrl, 'qrcode');
    button.handler = () => { this.store.openAddressFile(address); };
    return button;
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions
   * @param address
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, address: AddressModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'delete':
          await this.store.delete(address, this.isReadOnly());
          break;
        case 'view':
          await this.store.edit(address, true);
          break;
        case 'edit':
          await this.store.edit(address, this.isReadOnly());
          break;
        case 'iban.generateQr':
          await this.store.generateQrEzs(address);
          break;
        case 'email.send':
          await this.store.sendEmail(address.email);
          break;
        case 'phone.call':
          await this.store.call(address.phone);
          break;
        case 'web.extract':
          this.subjectChanged.emit(await this.store.extractWeb(address));
          break;
        case 'postal.view':
          await this.store.showPostalAddress(address);
          break;
        case 'postal.move':
          await this.store.move(address);
          break;
        case 'postal.correct':
          await this.store.correct(address);
          break;
        case 'postal.editMove':
          await this.store.editMove(address);
          break;
        case 'postal.cancelMove':
          await this.store.cancelMove(address);
          break;
        case 'file.upload':
          await this.store.uploadFile(address);
          break;
        // 'web.open', 'iban.view' and 'file.view' are handled synchronously by their button
        // handlers (Safari popup blocker).
      }
    }
  }

  protected async showHistory(event: Event): Promise<void> {
    event.stopPropagation();   // the header toggles the accordion
    await this.store.showPostalHistory();
  }

  public async add(): Promise<void> {
    this.store.add(this.isReadOnly());
  }

  /******************************** helpers ******************************************* */
  /** «ab 01.03.2027» on an announced address, «bis 28.02.2027» on the address it replaces */
  protected dateLabel(address: AddressModel): { kind: 'from' | 'until'; date: string } | undefined {
    return residenceDateLabel(address, getTodayStr(DateFormat.StoreDate));
  }

  protected isVisibleToUser(address: AddressModel): boolean {
    switch(address.addressChannel) {
      case 'phone': 
        return isVisibleToUser(this.priv().showPhone, this.currentUser());
      case 'email':
        return isVisibleToUser(this.priv().showEmail, this.currentUser());
      case 'postal':
        return isVisibleToUser(this.priv().showPostalAddress, this.currentUser());
      case 'bankaccount':
        return isVisibleToUser(this.priv().showIban, this.currentUser());
      default: return true;
    }
  }
}
