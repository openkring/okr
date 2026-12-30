import { Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonButton, IonCol, IonGrid, IonIcon, IonLabel, IonNote, IonRow, IonToolbar } from '@ionic/angular';
import { catchError, firstValueFrom, from, of, timeout } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { AlertService, downloadFromUrl, resourceParams } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat, fill, getTodayStr } from '@okr/shared-util-core';

import { AvatarService } from '@okr/avatar-data-access';
import { DocGenerationService, GenerateDocumentResponse } from '@okr/content-pdf-template-data-access';
import { AccountingConfigService } from '@okr/finance-accounting-data-access';
import { ownerDisplayName, parseOwnerKey, resolveOwnerKey } from '@okr/finance-accounting-util';
import { AccountService } from '@okr/finance-account-data-access';
import { AddressService } from '@okr/subject-address-data-access';
import { loadOwnerAddressLine } from '@okr/finance-reporting-feature';
import { ReportingService } from '@okr/finance-reporting-data-access';
import {
  buildReportDocument, buildSplitProjectResult, filterLinesByDimension, printableRows, REPORTING_I18N_KEYS, ReportDocumentLabels,
  ReportingI18n, reportTemplateRows, ReportTemplatePayload, sumLinesByAccount, withProjectAllocations,
} from '@okr/finance-reporting-util';
import { CostAllocationService } from '@okr/finance-budget-data-access';
import { projectAllocationRows, projectResultSources } from '@okr/finance-budget-util';
import { CostCenterService } from '@okr/finance-cost-center-data-access';
import { ReportTable } from '@okr/finance-reporting-ui';
import { PROJECT_I18N_KEYS } from '@okr/project-project-util';

/** A stalled Firestore never answers; the PDF then prints without the logo. */
const LOGO_TIMEOUT_MS = 8_000;

/**
 * Result of one project (spec 3.14 Phase 4): Einnahmen and Ausgaben from the booking lines that
 * carry the project's `projectKey` (Kostenträger), over all fiscal years, closed by the net result.
 * Split by booking direction (`buildSplitProjectResult`): an account booked both ways appears under
 * both headings, so every amount is positive.
 * The PDF prints what the page shows (opened accounts with their bookings), headed by the logo,
 * name and address of the books' owner (`AccountingConfig.ownerKey`, an org or a person; only an org
 * brings a logo; no owner = none printed, spec 1.105), through the `report` template the
 * accounting settings name (`projectReportTemplateId`); without one, the built-in layout.
 * Read from the app's default books (`defaultAccountingTenantId`, NOT the app tenant); lines of other
 * books are not reached from here.
 */
@Component({
  selector: 'okr-project-result',
  standalone: true,
  imports: [SvgIconPipe, Spinner, EmptyList, ReportTable, IonToolbar, IonButton, IonIcon, IonGrid, IonRow, IonCol, IonLabel, IonNote],
  template: `
    @if (isLoading()) {
      <okr-spinner />
    } @else if (!hasLines()) {
      <okr-empty-list [message]="i18n.resultEmpty()" />
    } @else {
      <ion-toolbar>
        <ion-note slot="start" class="ion-padding-start">{{ booksNote() }}</ion-note>
        <ion-button slot="end" fill="clear" [disabled]="exporting()" (click)="exportPdf()">
          <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
          {{ i18n.exportPdf() }}
        </ion-button>
      </ion-toolbar>
      <ion-toolbar color="primary">
        <ion-grid>
          <ion-row>
            <ion-col size-md="2" class="ion-hide-sm-down"><ion-label><strong>{{ reporting.col_account() }}</strong></ion-label></ion-col>
            <ion-col size="9" size-md="8"><ion-label><strong>{{ reporting.col_name() }}</strong></ion-label></ion-col>
            <ion-col size="3" size-md="2" class="ion-text-end"><ion-label><strong>{{ i18n.resultTotal() }}</strong></ion-label></ion-col>
          </ion-row>
        </ion-grid>
      </ion-toolbar>
      <okr-report-table [rows]="rows()" [showPrevious]="false" [interactive]="false" [details]="bookingDetails()" [(openKeys)]="openKeys" />
    }
  `
})
export class ProjectResult {
  private readonly appStore = inject(AppStore);
  private readonly accountService = inject(AccountService);
  private readonly reportingService = inject(ReportingService);
  private readonly docGenerationService = inject(DocGenerationService);
  private readonly alertService = inject(AlertService);
  private readonly configService = inject(AccountingConfigService);
  private readonly addressService = inject(AddressService);
  private readonly i18nService = inject(I18nService);
  private readonly avatarService = inject(AvatarService);
  private readonly env = inject(ENV);

  public readonly projectKey = input.required<string>();
  public readonly projectName = input<string>('');
  /** StoreDates of the project; they make the period of the PDF ('' = open end). */
  public readonly startDate = input<string>('');
  public readonly endDate = input<string>('');

  protected readonly i18n = this.i18nService.translateAll(PROJECT_I18N_KEYS);
  protected readonly reporting = this.i18nService.translateAll(REPORTING_I18N_KEYS) as ReportingI18n;

  /**
   * The app's default books (`AppConfig.defaultAccountingTenantId`, as the accounting menu's '@BOOKS@') — never
   * the app tenant: tenant 'scs' keeps the books 'scs' and 'gss'. '' = no books ⇒ the empty state.
   */
  private readonly accountingTenantId = computed(() => this.appStore.appConfig().defaultAccountingTenantId ?? '');

  private readonly accountsResource = rxResource({
    params: resourceParams(() => ({ id: this.accountingTenantId() })),
    stream: ({ params }) => params.id ? this.accountService.list(params.id) : of([]),
  });
  // Umlagen onto projects (D26): the rules and the Kostenstelle tree of the books (readable for privileged)
  private readonly allocationService = inject(CostAllocationService);
  private readonly costCenterService = inject(CostCenterService);
  private readonly rulesResource = rxResource({
    params: resourceParams(() => ({ id: this.accountingTenantId() })),
    stream: ({ params }) => params.id ? this.allocationService.list(params.id) : of([]),
  });
  private readonly costCentersResource = rxResource({
    params: resourceParams(() => ({ id: this.accountingTenantId() })),
    stream: ({ params }) => params.id ? this.costCenterService.list(params.id) : of([]),
  });

  /**
   * Whose lines are read: the project's own and the bases of the Umlagen it receives — never the whole ledger.
   * undefined (= no read yet) until the rules and the Kostenstelle tree are there; no project = no read either
   * (an empty key would match every line without a project).
   */
  private readonly sources = computed(() => !this.projectKey() || this.rulesResource.isLoading() || this.costCentersResource.isLoading()
    ? undefined
    : projectResultSources(this.rulesResource.value() ?? [], this.projectKey(), this.costCentersResource.value() ?? [], this.accountingTenantId()));
  private readonly linesResource = rxResource({
    params: resourceParams(() => {
      const sources = this.sources();
      return sources ? { id: this.accountingTenantId(), ...sources } : undefined;
    }),
    stream: ({ params }) => params.id ? this.reportingService.getLinesOf(params.id, params.projectKeys, params.costCenterKeys) : of([]),
  });
  /** The bookings behind those lines: one read per set of bookings, not live (as the journal, spec 1.102). */
  private readonly bookingsResource = rxResource({
    params: resourceParams(() => {
      const lines = this.linesResource.value();
      return lines ? { id: this.accountingTenantId(), keys: [...new Set(lines.map(l => l.bookingKey))].sort() } : undefined;
    }),
    stream: ({ params }) => from(this.reportingService.getBookings(params.id, params.keys)).pipe(catchError(error => {
      this.alertService.error(`ProjectResult.getBookings: ${error}`);
      return of([]);
    })),
  });

  private readonly configResource = rxResource({
    params: resourceParams(() => ({ id: this.accountingTenantId() })),
    stream: ({ params }) => params.id ? this.configService.read(params.id) : of(undefined),
  });
  private readonly currency = computed(() => this.configResource.value()?.functionalCurrency ?? 'CHF');
  protected readonly booksNote = computed(() => fill(this.i18n.resultBooks(), { tenant: this.accountingTenantId() }));

  protected readonly isLoading = computed(() =>
    this.accountsResource.isLoading() || this.rulesResource.isLoading() || this.costCentersResource.isLoading()
    || this.linesResource.isLoading() || this.bookingsResource.isLoading());

  /** Only this project's lines — all fiscal years (a project's actuals span years). */
  private readonly projectLines = computed(() =>
    filterLinesByDimension(this.linesResource.value() ?? [], 'projectKey', new Set([this.projectKey()])));
  private readonly amounts = computed(() => sumLinesByAccount(this.projectLines(), this.bookingsResource.value() ?? [], '', ''));
  /** Only posted amounts count — or Umlagen received (D26): a project with neither shows the empty state. */
  protected readonly hasLines = computed(() => this.amounts().size > 0 || this.allocations().some(a => a.actual !== 0));

  /** Einnahmen and Ausgaben by booking direction, then the net (Gewinn/Verlust); the bookings behind each account row. */
  /** Umlagen of this project (D26), Ist only */
  private readonly allocations = computed(() => projectAllocationRows(
    (this.rulesResource.value() ?? []).filter(r => !r.isArchived), this.projectKey(), this.linesResource.value() ?? [],
    this.bookingsResource.value() ?? [], this.accountsResource.value() ?? [], this.costCentersResource.value() ?? [],
    this.configResource.value()?.fiscalYearStart ?? 1, this.accountingTenantId()));
  private readonly result = computed(() => withProjectAllocations(buildSplitProjectResult(
    this.accountsResource.value() ?? [], this.projectLines(), this.bookingsResource.value() ?? [],
    { income: this.i18n.resultIncome(), expense: this.i18n.resultExpense(), net: this.i18n.resultNet() }), this.allocations()));
  protected readonly rows = computed(() => this.result().rows);
  protected readonly bookingDetails = computed(() => this.result().details);
  /** account rows opened on the page — the PDF lists their bookings too */
  protected readonly openKeys = signal<ReadonlySet<string>>(new Set());

  /** an export is running — a first render takes several seconds */
  protected readonly exporting = signal(false);

  protected async exportPdf(): Promise<void> {
    if (this.exporting()) return;
    this.exporting.set(true);
    try {
      const config = this.configResource.value();
      // The books' own owner only — never app-config ownerOrgId or the tenant id (accountingTenantId ≠ tenantId).
      const ownerKey = resolveOwnerKey(config);
      const owner = parseOwnerKey(ownerKey);
      const orgName = ownerDisplayName(ownerKey, key => this.appStore.getOrg(key), key => this.appStore.getPerson(key));
      // an owner not loaded prints nothing at all — no bare address line without a name
      const orgAddress = owner && orgName ? await loadOwnerAddressLine(this.addressService, ownerKey) : '';
      const generatedOn = viewDate(getTodayStr(DateFormat.StoreDate));
      const title = fill(this.i18n.resultPdfTitle(), { name: this.projectName() || this.projectKey() });
      const periodValue = this.periodValue();
      const books = this.booksNote();
      const amounts = fill(this.reporting.pdf_amounts(), { currency: this.currency() });
      const printed = printableRows(this.rows(), this.bookingDetails(), this.openKeys(), viewDate);
      const filename = `projektergebnis-${this.projectKey()}.pdf`;
      const templateId = config?.projectReportTemplateId ?? '';

      let result: GenerateDocumentResponse;
      if (templateId) {
        const payload: ReportTemplatePayload = {
          title, orgName, orgAddress, logoUrl: owner?.modelType === 'org' ? await this.orgLogoUrl(owner.key) : '',
          created: this.reporting.pdf_created(), generatedOn,
          facts: [
            ...(orgName ? [{ label: this.reporting.pdf_address(), value: orgAddress ? `${orgName}, ${orgAddress}` : orgName }] : []),
            { label: this.reporting.pdf_period(), value: periodValue },
          ],
          books, amounts,
          columns: { account: this.reporting.col_account(), name: this.reporting.col_name(), amount: this.i18n.resultTotal() },
          rows: reportTemplateRows(printed),
          project: { key: this.projectKey(), name: this.projectName(), startDate: this.startDate(), endDate: this.endDate() },
        };
        result = await this.docGenerationService.generate({
          templateId, payload,
          options: { storageMode: 'ephemeral', filename, metadata: { entityType: 'project-result', entityId: this.projectKey() } },
        });
      } else {
        // built-in layout: raw-HTML mode, which the server reserves for admins and which cannot load a logo
        const labels: ReportDocumentLabels = {
          title,
          created: this.reporting.pdf_created(),
          address: this.reporting.pdf_address(),
          period: this.reporting.pdf_period(),
          periodValue,
          books,
          amounts,
          watermark: '',
          colAccount: this.reporting.col_account(),
          colName: this.reporting.col_name(),
          colCurrent: this.i18n.resultTotal(),
          colPrevious: '',
        };
        const html = buildReportDocument(printed, { variant: 'final', showPrevious: false, orgName, orgAddress, generatedOn, labels });
        result = await this.docGenerationService.printHtml(html, filename, 'project-result', this.projectKey());
      }
      const saved = await downloadFromUrl(result.url, filename, { feature: 'finance', pii: true });
      if (!saved) window.open(result.url, '_blank');
      await this.alertService.showToast(fill(this.reporting.pdf_conf(), { filename }));
    } catch (error) {
      this.alertService.error(`ProjectResult.exportPdf: ${error}`);
    } finally {
      this.exporting.set(false);
    }
  }

  /** «01.05.2026 – 30.06.2026» from the project dates; a missing end stays open, no dates at all = every booking year. */
  private periodValue(): string {
    const from = viewDate(this.startDate());
    const to = viewDate(this.endDate());
    return from || to ? `${from || '…'} – ${to || '…'}` : this.i18n.resultPeriodAll();
  }

  /**
   * The org's logo (its avatar) as an absolute imgix URL, '' when it has none. Raster images are
   * scaled to print height without cropping; an SVG goes out as stored (imgix cannot rasterise it).
   */
  private async orgLogoUrl(orgKey: string): Promise<string> {
    const storagePath = await firstValueFrom(this.avatarService.getRelStorageUrl(`org.${orgKey}`).pipe(timeout({ first: LOGO_TIMEOUT_MS }))).catch(() => '');
    if (!storagePath) return '';
    const url = `${this.env.services.imgixBaseUrl}/${storagePath}`;
    return storagePath.toLowerCase().endsWith('.svg') ? url : `${url}?h=240&fit=max&fm=png`;
  }
}

/** StoreDate → «dd.mm.yyyy»; '' stays ''. */
function viewDate(storeDate: string): string {
  return storeDate ? convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.ViewDate, false) || storeDate : '';
}
