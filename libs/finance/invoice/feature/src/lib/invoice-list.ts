import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import {
  ActionSheetController, ActionSheetOptions, IonAvatar, IonButton, IonButtons, IonChip, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonListHeader, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar, PopoverController, ToastController,
} from '@ionic/angular';
import { InvoiceModel, RoleName } from '@okr/shared-models';
import { DonorReceiptService } from '@okr/finance-booking-data-access';
import { DONOR_RECEIPT_I18N, DonorReceiptI18n, DonorReceiptList } from '@okr/finance-booking-ui';
import { DonorReceiptEntry, donorReceiptKey } from '@okr/finance-booking-util';
import { I18nService } from '@okr/shared-i18n';
import {
  canCreatePaymentConfirmation, canCreateReminder, canEmailInvoice, hasInvoiceVoucher, invoiceDisplayState, invoiceStateColor, invoiceStateLabel, isDraftInvoice, isOverdueInvoice, isPayableState, mayReadInvoiceDocuments, waivableReminder,
} from '@okr/finance-invoice-util';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, formatMinorAmount, ListFilter, Spinner, ImgDirective } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions, error } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat, getTodayStr, getYear, getYearList, hasRole, contextMenuId } from '@okr/shared-util-core';

import { AvatarPipe } from '@okr/avatar-ui';
import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { AccountingBooks, AccountingSegments, ReadOnlyBanner } from '@okr/finance-accounting-feature';

import { InvoiceStore } from './invoice.store';

@Component({
  selector: 'okr-invoice-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [InvoiceStore],
  imports: [
    AccountingSegments, AccountingBooks,
    ImgDirective, SvgIconPipe, AvatarPipe,
    Spinner, ListFilter, EmptyList, Menu, ReadOnlyBanner, DonorReceiptList,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon, IonPopover,
    IonContent, IonLabel, IonGrid, IonRow, IonCol, IonAvatar, IonChip, IonList, IonItem, IonListHeader
  ],
  styles: [`
    .attach-icon { font-size: 0.9rem; vertical-align: middle; margin-left: 4px; color: var(--ion-color-medium); }
    .inv-id { font-size: 0.8rem; }
    .inv-title { font-size: 1rem; }
    .amount { text-align: right; }
    .state { text-align: right; }
    .overdue { color: var(--ion-color-danger); }
    ion-chip { font-size: 0.8rem; padding-top: 0px; padding-bottom: 0px; height: 12px; }
    ion-avatar { height: 30px; width: 30px; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }} {{ listId() === 'all' ? store.i18n.list_title_receivables() : store.i18n.list_title() }}</ion-title>
        @if(canWriteDrafts()) {
          <okr-accounting-books slot="end" />
          <ion-buttons slot="end">
            @if (menuItemsStore.canOpen(contextMenuName())) {
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"
                (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content>
                    <okr-menu [menuName]="contextMenuName()" />
                    <!-- not a menuItems row: it is offered only while the list holds drafts -->
                    @if (canIssueAllDrafts() || canRunMahnlauf()) {
                      <ion-list lines="none">
                        @if (canIssueAllDrafts()) {
                          <ion-item button="true" detail="false" (click)="selectPopoverAction('issueAllDrafts')">
                            <ion-icon slot="start" src="{{ 'send' | svgIcon }}" />
                            <ion-label>{{ store.i18n.issue_all() }}</ion-label>
                          </ion-item>
                        }
                        <!-- likewise not a menuItems row: offered only while invoices of the list are due for a reminder -->
                        @if (canRunMahnlauf()) {
                          <ion-item button="true" detail="false" (click)="selectPopoverAction('mahnlauf')">
                            <ion-icon slot="start" src="{{ 'alarm' | svgIcon }}" />
                            <ion-label>{{ store.i18n.mahnlauf() }}</ion-label>
                          </ion-item>
                        }
                      </ion-list>
                    }
                  </ion-content>
                </ng-template>
              </ion-popover>
            }
          </ion-buttons>
        }
      </ion-toolbar>
      <okr-accounting-segments />
      <okr-list-filter
        (searchTermChanged)="onSearchTermChange($event)"
        (stateChanged)="onStateSelected($event)" [states]="states()"
        (yearChanged)="onYearSelected($event)" [years]="years()"
      />
    </ion-header>

    <ion-content>
      <okr-read-only-banner [message]="store.i18n.read_only_banner()" />
      @if(isLoading()) {
        <okr-spinner />
      } @else if(filteredInvoices().length === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-grid>
          @for(invoice of filteredInvoices(); track invoice.okey) {
            <ion-row [class.overdue]="isOverdue(invoice) && !hasHint(invoice)" (click)="showActions(invoice)">
              <ion-col size="2" class="ion-align-self-center">{{ formatDate(invoice.invoiceDate) }}</ion-col>
              <ion-col size="1">
                @if(invoice.receiver; as r) {
                  <ion-avatar>
                    <img okrImg src="{{ r.modelType + '.' + r.key | avatar:r.modelType }}" alt="Receiver Logo" />
                  </ion-avatar>
                }
              </ion-col>
              <ion-col>
                <ion-label>
                  <span class="inv-id">{{ invoice.invoiceId }}</span>
                  @if(hasVoucher(invoice)) { <ion-icon class="attach-icon" src="{{ 'attachment' | svgIcon }}" aria-hidden="true" /> }
                  <p class="inv-title">{{ invoice.title }}</p>
                </ion-label>
              </ion-col>
              <ion-col size="2" class="ion-align-self-center ion-text-end">{{ getAmount(invoice.totalAmount?.amount) }}</ion-col>
              <ion-col size="2" class="state">
                @if(hasHint(invoice)) {
                  <!-- a booking that probably paid this invoice exists (spec 1.86) -->
                  <ion-chip [outline]="true" size="small" color="warning">{{ store.i18n.payment_hint() }}</ion-chip>
                } @else {
                  <ion-chip [outline]="true" size="small" [color]="getStateColor(displayState(invoice))">
                    {{ getStateLabel(displayState(invoice)) }}
                  </ion-chip>
                }
              </ion-col>
            </ion-row>
          }
        </ion-grid>
      }
      <!-- «Gönnerbestätigung» (spec 1.210): only on «Meine Rechnungen», also under an empty list -->
      @if (donorReceipts().length > 0) {
        <ion-list-header>
          <ion-label>{{ donorI18n.title() }}</ion-label>
        </ion-list-header>
        <okr-donor-receipt-list [entries]="donorReceipts()" [busyKey]="donorBusyKey()" [i18n]="donorI18n" (download)="downloadDonorReceipt($event)" />
      }
    </ion-content>
  `
})
export class InvoiceList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(InvoiceStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly router = inject(Router);
  private readonly popoverController = inject(PopoverController);
  private readonly donorReceiptService = inject(DonorReceiptService);
  private readonly toastController = inject(ToastController);
  protected readonly donorI18n = inject(I18nService).translateAll(DONOR_RECEIPT_I18N) as DonorReceiptI18n;
  protected readonly donorReceipts = signal<DonorReceiptEntry[]>([]);
  protected readonly donorBusyKey = signal('');
  private donorReceiptsRequested = false;

  // inputs
  public readonly listId = input.required<string>();  // all, my, personKey
  public readonly contextMenuName = input.required<string>();
  // `?invoiceKey=<okey>` (query param): the journal's "Rechnung anzeigen" opens that invoice's view modal here
  public readonly invoiceKey = input<string | undefined>();
  private openedKey = '';

  // computed
  // Unique per instance: Ionic keeps the previous page in the DOM, so a fixed id (same for scs and gss books)
  // binds the popover of the next page to the hidden button of the previous one.
  protected readonly popupId = contextMenuId('c_invoices');
  private readonly today = getTodayStr();
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly filteredInvoices = computed(() => this.store.filteredInvoices());
  protected readonly filteredCount = computed(() => this.filteredInvoices().length);
  protected readonly currentUser = computed(() => this.store.appStore.currentUser());
  protected readonly imgixBaseUrl = computed(() => this.store.appStore.env.services.imgixBaseUrl);
  // up to next year: invoices may be dated ahead
  protected years = computed(() => getYearList(getYear() + 1, 9));
  protected states = computed(() => this.store.states());
  /** "Alle Entwürfe ausstellen": treasurer, native books, and only while the list holds drafts */
  protected readonly canIssueAllDrafts = computed(() =>
    this.store.isExternallyManaged() === false && hasRole('treasurer', this.currentUser()) && this.store.draftsToIssue().length > 0);
  /** "Mahnlauf": treasurer, native books, and only while invoices of the list are due for a reminder */
  protected readonly canRunMahnlauf = computed(() =>
    this.store.isExternallyManaged() === false && hasRole('treasurer', this.currentUser()) && this.store.mahnlaufInvoices().length > 0);

  /** quick action from the accounting overview (spec 1.100 §4.4), e.g. ?action=add */
  public readonly action = input<string | undefined>();

  /******************************** constructor ******************************************* */
  constructor() {
    effect(() => {
      const action = this.action();
      if (!action) return;
      untracked(() => void this.runQuickAction(action));
    });
    effect(() => {
      const listId = this.listId();
      if (listId) this.store.setListId(listId);
    });
    // «Meine Rechnungen» only, and once — not on every filter change
    effect(() => {
      if (this.listId() !== 'my' || this.donorReceiptsRequested) return;
      this.donorReceiptsRequested = true;
      untracked(() => void this.loadDonorReceipts());
    });
    // once the list is loaded; only once per key, so closing the modal does not reopen it
    effect(() => {
      const key = this.invoiceKey() ?? '';
      if (!key || key === this.openedKey) return;
      const invoice = (this.store.allInvoicesResource.value() ?? []).find(d => d.okey === key);
      if (!invoice) return;
      this.openedKey = key;
      void untracked(() => this.store.view(invoice));
    });
  }

  /******************************** setters (filter) ******************************************* */
  protected onSearchTermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected onStateSelected(state: string): void {
    this.store.setSelectedState(state);
  }

  protected onYearSelected(year: number): void {
    this.store.setSelectedYear(year);
  }

  /******************************** donor receipts (spec 1.210) ******************************************* */
  private async loadDonorReceipts(): Promise<void> {
    this.donorReceipts.set(await this.donorReceiptService.summary());
  }

  protected async downloadDonorReceipt(entry: DonorReceiptEntry): Promise<void> {
    this.donorBusyKey.set(donorReceiptKey(entry));
    try {
      // no await before this call: the service opens the window synchronously inside the click
      const result = await this.donorReceiptService.download(entry);
      if (result === 'no-address') await this.toast(this.donorI18n.noAddress());
      else if (result === 'failed') await this.toast(this.donorI18n.failed());
    } finally {
      this.donorBusyKey.set('');
    }
  }

  private async toast(message: string): Promise<void> {
    const toast = await this.toastController.create({ message, duration: 2500 });
    await toast.present();
  }

  /******************************** getters ******************************************* */

  protected getAmount(cents?: number): string {
    if (cents === undefined) return '';
    return formatMinorAmount(cents);
  }

  /** overdue = open and past its due date; computed, the stored state stays `pending` */
  protected isOverdue(invoice: InvoiceModel): boolean {
    return isOverdueInvoice(invoice, this.today);
  }

  /** a booking that probably paid this open invoice exists (spec 1.86) */
  /** at least one Beleg: the issued PDF or a reminder PDF */
  protected hasVoucher(invoice: InvoiceModel): boolean {
    return hasInvoiceVoucher(invoice);
  }

  protected hasHint(invoice: InvoiceModel): boolean {
    return this.store.paymentHints().has(invoice.okey);
  }

  protected displayState(invoice: InvoiceModel): string {
    return invoiceDisplayState(invoice, this.today);
  }

  protected getStateColor(state: string): string {
    return invoiceStateColor(state);
  }

  protected getStateLabel(state: string): string {
    return invoiceStateLabel(state, this.store.i18n);
  }

  protected formatDate(storeDate: string): string {
    return convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.ViewDate) ?? storeDate;
  }

  /** runs the quick action from the accounting overview, after dropping it from the url (spec 1.100 §4.4) */
  private async runQuickAction(action: string): Promise<void> {
    await this.router.navigate([], { queryParams: { action: null }, queryParamsHandling: 'merge', replaceUrl: true });
    if (this.store.isExternallyManaged()) return;
    switch (action) {
      case 'add': await this.store.add(); break;
    }
  }

  /******************************* actions *************************************** */
  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      case 'add': await this.store.add(); break;
      case 'exportRaw': await this.store.export('raw', this.filteredInvoices()); break;
      // Offene Posten (spec 1.86): the reconciliation of these books
      case 'openItems': await this.router.navigate(['/accounting', this.store.accountingStore.accountingTenantId(), 'open-items']); break;
      case 'issueAllDrafts': await this.store.issueAllDrafts(); break;
      case 'mahnlauf': await this.store.runMahnlauf(); break;
      default: error(undefined, `InvoiceList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
    this.cdr.markForCheck();
  }

  protected async selectPopoverAction(action: string): Promise<void> {
    await this.popoverController.dismiss(action);
  }

  protected async showActions(invoice: InvoiceModel): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.as_title());
    await this.addActionSheetButtons(options, invoice);
    await this.executeActions(options, invoice);
  }

  /**
   * A native draft is edited, issued or deleted; `issuing` (a transient server state) only shows its
   * details. An open invoice (`pending`, or the migrated `partial` / `unpaid`) takes a payment, a
   * `pending` one can also be cancelled — those write actions are for the treasurer. The treasurer also
   * creates the next reminder of an open invoice, mails the invoice PDF or the latest reminder PDF, and
   * opens the latest reminder PDF (spec 1.76 phase 3); the latest reminder is not mailed once its fee
   * is waived. The treasurer can also waive the fee of the latest waivable reminder (*Gebühr erlassen*, D18). A paid invoice
   * offers its payment confirmation to whoever may read its documents (treasurer, privileged, or its
   * receiver). Every issued invoice shows its PDF.
   * Books kept in bexio are read-only here: details, PDF and the payment confirmation.
   */
  private async addActionSheetButtons(options: ActionSheetOptions, invoice: InvoiceModel): Promise<void> {
    const base = this.imgixBaseUrl();
    const i18n = this.store.i18n;
    if (this.store.isExternallyManaged() !== false) {
      options.buttons.push(createActionSheetButton('invoice.view', i18n.view(), base, 'eye-on'));
      options.buttons.push(createActionSheetButton('invoice.showpdf', i18n.show_pdf(), base, 'download'));
    } else if (isDraftInvoice(invoice)) {
      if (this.canWriteDrafts()) {
        options.buttons.push(createActionSheetButton('invoice.edit', i18n.update(), base, 'edit'));
        options.buttons.push(createActionSheetButton('invoice.preview', i18n.show_preview(), base, 'eye-on'));
        options.buttons.push(createActionSheetButton('invoice.issue', i18n.issue(), base, 'send'));
        options.buttons.push(createActionSheetButton('invoice.delete', i18n.delete(), base, 'trash'));
      } else {
        options.buttons.push(createActionSheetButton('invoice.view', i18n.view(), base, 'eye-on'));
      }
    } else if (invoice.state === 'issuing') {
      // an interrupted issue: issueInvoice resumes it with the number it already has
      if (this.canWriteDrafts()) {
        options.buttons.push(createActionSheetButton('invoice.issue', i18n.issue(), base, 'send'));
      }
      options.buttons.push(createActionSheetButton('invoice.view', i18n.view(), base, 'eye-on'));
    } else {
      if (isPayableState(invoice.state) && this.canWriteDrafts()) {
        options.buttons.push(createActionSheetButton('invoice.payment', i18n.payment(), base, 'chf'));
      }
      if (canCreateReminder(invoice) && this.canWriteDrafts()) {
        options.buttons.push(createActionSheetButton('invoice.createReminder', i18n.reminder_create(), base, 'alarm'));
      }
      if (waivableReminder(invoice) && this.canWriteDrafts()) {
        options.buttons.push(createActionSheetButton('invoice.waiveFee', i18n.waive_fee(), base, 'cancel-circle'));
      }
      if (canEmailInvoice(invoice) && this.canWriteDrafts()) {
        options.buttons.push(createActionSheetButton('invoice.sendEmail', i18n.email_send(), base, 'email'));
      }
      if (canEmailInvoice(invoice) && this.canWriteDrafts()) {
        // printed and mailed by hand: there is no other way to tell the system
        options.buttons.push(createActionSheetButton('invoice.markPost', i18n.email_post(), base, 'mail'));
      }
      if (invoice.state === 'pending' && this.canWriteDrafts()) {
        options.buttons.push(createActionSheetButton('invoice.cancelInvoice', i18n.cancel_invoice(), base, 'cancel-circle'));
      }
      if (canCreatePaymentConfirmation(invoice) && mayReadInvoiceDocuments(invoice, this.currentUser() ?? undefined)) {
        options.buttons.push(createActionSheetButton('invoice.paymentConfirmation', i18n.payment_confirmation(), base, 'document'));
      }
      options.buttons.push(createActionSheetButton('invoice.showpdf', i18n.show_pdf(), base, 'download'));
      options.buttons.push(createActionSheetButton('invoice.view', i18n.view(), base, 'eye-on'));
    }
    if (this.store.isExternallyManaged() !== false && canCreatePaymentConfirmation(invoice)) {
      options.buttons.push(createActionSheetButton('invoice.paymentConfirmation', i18n.payment_confirmation(), base, 'document'));
    }
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), base, 'cancel'));
    if (options.buttons.length === 1) options.buttons = [];
  }

  private async executeActions(options: ActionSheetOptions, invoice: InvoiceModel): Promise<void> {
    if (options.buttons.length === 0) return;
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'invoice.view': await this.store.view(invoice); break;
      case 'invoice.showpdf': await this.store.showPdf(invoice); break;
      case 'invoice.paymentConfirmation': await this.store.createPaymentConfirmation(invoice); break;
      case 'invoice.edit': await this.store.edit(invoice, false); break;
      case 'invoice.issue': await this.store.issue(invoice); break;
      case 'invoice.delete': await this.store.delete(invoice); break;
      case 'invoice.payment': await this.store.recordPayment(invoice, this.store.paymentHints().get(invoice.okey)); break;
      case 'invoice.cancelInvoice': await this.store.cancelInvoice(invoice); break;
      case 'invoice.waiveFee': await this.store.waiveReminderFee(invoice); break;
      case 'invoice.createReminder': await this.store.createReminder(invoice); break;
      case 'invoice.sendEmail': await this.store.sendInvoiceEmail(invoice); break;
      case 'invoice.preview': await this.store.preview(invoice); break;
      case 'invoice.markPost': await this.store.markSentByPost(invoice); break;
    }
    this.cdr.markForCheck();
  }

  /******************************* helpers *************************************** */
  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

  /** writeInvoice and issueInvoice accept treasurer (and admin) only — not privileged */
  protected canWriteDrafts(): boolean {
    return hasRole('treasurer', this.currentUser());
  }

}
