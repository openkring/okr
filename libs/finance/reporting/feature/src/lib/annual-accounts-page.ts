import { Component, computed, inject, linkedSignal, resource, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import {
  IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonLabel, IonMenuButton, IonRow, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';
import { of } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { resourceParams } from '@okr/shared-util-angular';

import { AccountService } from '@okr/finance-account-data-access';
import { LedgerBalanceService } from '@okr/finance-reporting-data-access';
import { ReportTable } from '@okr/finance-reporting-ui';
import { annualStatementRows, defaultExpandedKeys, REPORTING_I18N_KEYS, ReportingI18n, ReportKind } from '@okr/finance-reporting-util';

/**
 * Jahresrechnungen (route `/annual-accounts`, menu «Finanzen»): Bilanz and Erfolgsrechnung of every closed (locked) past
 * fiscal year of the app's default books, for every member. Members cannot read the ledger, so the account totals come
 * from the `ledger` function (`getAnnualAccounts`), and an account row opens nothing.
 * The previous-year column shows the closed year before; the first closed year has none.
 */
@Component({
  selector: 'okr-annual-accounts-page',
  standalone: true,
  imports: [
    Spinner, EmptyList, ListFilter, ReportTable,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonSegment, IonSegmentButton,
    IonContent, IonGrid, IonRow, IonCol, IonLabel,
  ],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ i18n.annual_title() }}</ion-title>
      </ion-toolbar>
      @if (statement(); as current) {
        <okr-list-filter [showSearch]="false" [showAllYears]="false"
          (yearChanged)="selectedYear.set($event)" [years]="years()" [selectedYear]="current.year" />
        <ion-toolbar>
          <ion-segment color="secondary" [value]="kind()">
            <ion-segment-button value="balance" (click)="kind.set('balance')"><ion-label>{{ i18n.balance_title() }}</ion-label></ion-segment-button>
            <ion-segment-button value="income" (click)="kind.set('income')"><ion-label>{{ i18n.income_title() }}</ion-label></ion-segment-button>
          </ion-segment>
        </ion-toolbar>
        <ion-toolbar color="primary">
          <ion-grid>
            <ion-row>
              <ion-col size-md="2" class="ion-hide-sm-down"><ion-label><strong>{{ i18n.col_account() }}</strong></ion-label></ion-col>
              <ion-col [attr.size]="previous() ? 6 : 9" [attr.size-md]="previous() ? 6 : 8"><ion-label><strong>{{ i18n.col_name() }}</strong></ion-label></ion-col>
              <ion-col size="3" size-md="2" class="ion-text-end"><ion-label><strong>{{ current.label }}</strong></ion-label></ion-col>
              @if (previous(); as before) {
                <ion-col size="3" size-md="2" class="ion-text-end"><ion-label><strong>{{ before.label }}</strong></ion-label></ion-col>
              }
            </ion-row>
          </ion-grid>
        </ion-toolbar>
      }
    </ion-header>
    <ion-content>
      @if (statementsResource.error() || accountsResource.error()) {
        <okr-empty-list [message]="i18n.annual_error()" />
      } @else if (isLoading()) {
        <okr-spinner />
      } @else if (!statement()) {
        <okr-empty-list [message]="i18n.annual_empty()" />
      } @else {
        <okr-report-table [rows]="rows()" [showPrevious]="!!previous()" [accountsSelectable]="false" (groupToggled)="toggleExpand($event)" />
      }
    </ion-content>
  `,
})
export class AnnualAccountsPage {
  private readonly appStore = inject(AppStore);
  private readonly accountService = inject(AccountService);
  private readonly ledgerBalanceService = inject(LedgerBalanceService);
  protected readonly i18n = inject(I18nService).translateAll(REPORTING_I18N_KEYS) as ReportingI18n;

  /** Always the app's default books, never the ones a treasurer selected in the «Buchhaltung» menu. */
  private readonly params = resourceParams(() => ({
    userKey: this.appStore.currentUser()?.okey ?? '',   // wait for the session: the reads need a signed-in user
    books: this.appStore.appConfig().defaultAccountingTenantId ?? '',
  }));
  protected readonly statementsResource = resource({
    params: this.params,
    loader: async ({ params }) => params.userKey && params.books ? (await this.ledgerBalanceService.annualAccounts(params.books)).statements : [],
  });
  protected readonly accountsResource = rxResource({
    params: this.params,
    stream: ({ params }) => params.userKey && params.books ? this.accountService.list(params.books) : of([]),
  });

  protected readonly kind = signal<ReportKind>('balance');
  protected readonly selectedYear = signal(0);   // 0 = the newest closed year

  // `value()` throws while a resource is in error state: read it only when there is one
  private readonly statements = computed(() => this.statementsResource.hasValue() ? this.statementsResource.value() : []);
  private readonly accounts = computed(() => this.accountsResource.hasValue() ? this.accountsResource.value() : []);
  protected readonly isLoading = computed(() => !this.appStore.currentUser() || this.statementsResource.isLoading() || this.accountsResource.isLoading());
  protected readonly years = computed(() => this.statements().map(s => s.year));
  protected readonly statement = computed(() => this.statements().find(s => s.year === this.selectedYear()) ?? this.statements().at(0));
  protected readonly previous = computed(() => this.statements().find(s => s.year === (this.statement()?.year ?? 0) - 1));

  private readonly expandedKeys = linkedSignal(() => defaultExpandedKeys(this.accounts()));
  protected readonly rows = computed(() => {
    const statement = this.statement();
    if (!statement) return [];
    return annualStatementRows(this.kind(), this.accounts(), statement, this.previous(), this.expandedKeys(), {
      totalAssets: this.i18n.total_assets(), totalLiabilities: this.i18n.total_liabilities(),
      totalRevenue: this.i18n.total_revenue(), totalExpense: this.i18n.total_expense(),
      profit: this.i18n.year_profit(), loss: this.i18n.year_loss(),
    });
  });

  protected toggleExpand(okey: string): void {
    this.expandedKeys.update(keys => keys.includes(okey) ? keys.filter(k => k !== okey) : [...keys, okey]);
  }
}
