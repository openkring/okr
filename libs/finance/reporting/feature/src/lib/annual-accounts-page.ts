import { Component, computed, inject, linkedSignal, resource, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import {
  IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonLabel, IonMenuButton, IonPopover, IonRow, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';
import { of } from 'rxjs';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { DocGenerationService } from '@okr/content-pdf-template-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, downloadFile, exportCsv, resourceParams } from '@okr/shared-util-angular';
import { auditExport, contextMenuId, DateFormat, getImgixUrlWithAutoParams, getTodayStr } from '@okr/shared-util-core';

import { AccountService } from '@okr/finance-account-data-access';
import { LedgerBalanceService } from '@okr/finance-reporting-data-access';
import { ReportTable } from '@okr/finance-reporting-ui';
import {
  allExpandedKeys, annualStatementRows, defaultExpandedKeys, REPORTING_I18N_KEYS, ReportColumns, ReportingI18n, ReportKind, ReportRow, reportSectionHtml, reportToTable,
} from '@okr/finance-reporting-util';

/**
 * Jahresrechnungen (route `/annual-accounts`, menu «Finanzen»): Bilanz and Erfolgsrechnung of every closed (locked) past
 * fiscal year of the app's default books, for every member. Members cannot read the ledger, so the account totals come
 * from the `ledger` function (`getAnnualAccounts`), and an account row opens nothing.
 * The header context menu (`c-annual-accounts`) exports the visible statement, always fully expanded, as CSV or PDF.
 * The previous-year column shows the closed year before; the first closed year has none.
 */
@Component({
  selector: 'okr-annual-accounts-page',
  standalone: true,
  imports: [
    Menu, SvgIconPipe, Spinner, EmptyList, ListFilter, ReportTable,
    IonHeader, IonToolbar, IonButtons, IonButton, IonIcon, IonPopover, IonMenuButton, IonTitle, IonSegment, IonSegmentButton,
    IonContent, IonGrid, IonRow, IonCol, IonLabel,
  ],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ i18n.annual_title() }}</ion-title>
        @if (statement()) {
          <ion-buttons slot="end">
            @if (menuItemsStore.canOpen('c-annual-accounts')) {
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content><okr-menu menuName="c-annual-accounts" /></ion-content>
                </ng-template>
              </ion-popover>
            }
          </ion-buttons>
        }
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
  private readonly docGenerationService = inject(DocGenerationService);
  private readonly alertService = inject(AlertService);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly popupId = contextMenuId('c_annual_accounts');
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
  protected readonly rows = computed(() => this.statementRows(this.expandedKeys()));

  private statementRows(expandedKeys: string[]): ReportRow[] {
    const statement = this.statement();
    if (!statement) return [];
    return annualStatementRows(this.kind(), this.accounts(), statement, this.previous(), expandedKeys, {
      totalAssets: this.i18n.total_assets(), totalLiabilities: this.i18n.total_liabilities(),
      totalRevenue: this.i18n.total_revenue(), totalExpense: this.i18n.total_expense(),
      profit: this.i18n.year_profit(), loss: this.i18n.year_loss(),
    });
  }

  protected toggleExpand(okey: string): void {
    this.expandedKeys.update(keys => keys.includes(okey) ? keys.filter(k => k !== okey) : [...keys, okey]);
  }

  /** Context-menu actions: DB `call` items whose `url` is the method name. */
  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const method = $event.detail.data;
    if (!method) return;
    switch (method) {
      case 'exportCsv': await this.exportCsv(); break;
      case 'exportPdf': await this.exportPdf(); break;
      default: this.alertService.error(`AnnualAccountsPage.onPopoverDismiss: unknown method ${method}`);
    }
  }

  /** The visible statement with every account, whatever is collapsed on the page. */
  private exportData(): { rows: ReportRow[]; columns: ReportColumns; title: string; fileName: string } | undefined {
    const statement = this.statement();
    if (!statement) return undefined;
    const isBalance = this.kind() === 'balance';
    const books = this.appStore.appConfig().defaultAccountingTenantId;
    return {
      rows: this.statementRows(allExpandedKeys(this.accounts())),
      columns: { account: this.i18n.col_account(), name: this.i18n.col_name(), current: statement.label, previous: this.previous()?.label },
      title: `${isBalance ? this.i18n.balance_title() : this.i18n.income_title()} ${statement.label}`,
      fileName: `${isBalance ? 'bilanz' : 'erfolgsrechnung'}-${books}-${statement.label.replace('/', '-')}`,
    };
  }

  private async exportCsv(): Promise<void> {
    const data = this.exportData();
    if (!data) return;
    await exportCsv(reportToTable(data.rows, data.columns), `${data.fileName}.csv`, undefined, { feature: 'finance', pii: true });
    await this.alertService.showToast(this.i18n.export_conf());
  }

  /** Renders the statement with the `page-print` template («Seite drucken»); members may use templates, but not raw HTML. */
  private async exportPdf(): Promise<void> {
    const data = this.exportData();
    if (!data) return;
    const appConfig = this.appStore.appConfig();
    const filename = `${data.fileName}.pdf`;
    void this.alertService.showToast(this.i18n.annual_generating());   // the function takes a few seconds
    try {
      const result = await this.docGenerationService.generate({
        templateId: 'page-print',
        payload: {
          pageTitle: data.title,
          orgName: appConfig.appName,
          logoUrl: `${this.appStore.services.imgixBaseUrl()}/${getImgixUrlWithAutoParams(appConfig.logoUrl)}`,
          printedDate: getTodayStr(DateFormat.ViewDate),
          sections: [{ title: '', html: reportSectionHtml(data.rows, data.columns) }],
        },
        options: { outputFormat: 'pdf', storageMode: 'ephemeral', filename },
      });
      // not window.open: the browser blocks a new tab this long after the tap
      await downloadFile(result.url, filename);
      auditExport('pdf', { feature: 'finance', pii: true }, data.rows.length);
    } catch (ex) {
      console.error('AnnualAccountsPage.exportPdf failed:', ex);
      this.alertService.error(this.i18n.annual_pdf_error());
    }
  }
}
