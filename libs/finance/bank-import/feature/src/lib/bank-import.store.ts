import { computed, inject, resource } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { Router } from '@angular/router';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { BANK_IMPORT_MIMETYPES } from '@okr/shared-constants';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { BankImportRowModel, BankImportRowStatus, BillModel, InvoiceModel, BankProfileModel, BankRuleModel } from '@okr/shared-models';
import { AlertService, resourceParams } from '@okr/shared-util-angular';
import { DateFormat, fill, getTodayStr } from '@okr/shared-util-core';

import { UploadService } from '@okr/avatar-data-access';
import { AccountService } from '@okr/finance-account-data-access';
import { AccountingStore } from '@okr/finance-accounting-feature';
import { leafAccounts } from '@okr/finance-account-util';
import { BankImportRowService, PostBankImportResult } from '@okr/finance-bank-import-data-access';
import {
  BANK_IMPORT_I18N_KEYS, BankImportError, BankImportSortField, computeImportKeys, findAccountMismatches, isPdfFile, matchBillPayments, matchInvoicePayments, parseStatement, ParsedWarning,
  sortBankImportRows, toImportRows,
  unsettledReasonKey,
} from '@okr/finance-bank-import-util';
import { BillService } from '@okr/finance-bill-data-access';
import { BankProfileService } from '@okr/finance-bank-profile-data-access';
import { BankProfileStore } from '@okr/finance-bank-profile-feature';
import { BankRuleService } from '@okr/finance-bank-rule-data-access';
import { BankRuleStore } from '@okr/finance-bank-rule-feature';
import { applyRules, proposeBankRule } from '@okr/finance-bank-rule-util';
import { InvoiceService } from '@okr/finance-invoice-data-access';
import { VatCodeService } from '@okr/finance-vat-code-data-access';

import { extractPdfLines } from './pdf-text.util';

export type BankImportStatusFilter = BankImportRowStatus | 'all' | 'open';

type BankImportState = { statusFilter: BankImportStatusFilter; profileFilter: string; searchTerm: string; sortField: BankImportSortField; sortAsc: boolean };

export const BankImportStore = signalStore(
  withState<BankImportState>({ statusFilter: 'open', profileFilter: '', searchTerm: '', sortField: 'date', sortAsc: false }),
  withProps(() => ({
    rowService: inject(BankImportRowService),
    profileService: inject(BankProfileService),
    ruleService: inject(BankRuleService),
    accountService: inject(AccountService),
    vatCodeService: inject(VatCodeService),
    invoiceService: inject(InvoiceService),
    billService: inject(BillService),
    accountingStore: inject(AccountingStore),
    profileStore: inject(BankProfileStore),
    ruleStore: inject(BankRuleStore),
    appStore: inject(AppStore),
    uploadService: inject(UploadService),
    alertService: inject(AlertService),
    modalController: inject(ModalController),
    router: inject(Router),
    i18nService: inject(I18nService),
  })),
  withProps(store => ({
    i18n: store.i18nService.translateAll(BANK_IMPORT_I18N_KEYS),
    rowsResource: rxResource({
      params: resourceParams(() => ({ id: store.accountingStore.accountingTenantId() })),
      stream: ({ params }) => params.id ? store.rowService.list(params.id) : of([]),
    }),
    profilesResource: rxResource({
      params: resourceParams(() => ({ id: store.accountingStore.accountingTenantId() })),
      stream: ({ params }) => params.id ? store.profileService.list(params.id) : of([]),
    }),
    accountsResource: rxResource({
      params: resourceParams(() => ({ id: store.accountingStore.accountingTenantId() })),
      stream: ({ params }) => params.id ? store.accountService.list(params.id) : of([]),
    }),
    vatCodesResource: rxResource({
      params: resourceParams(() => ({ id: store.accountingStore.accountingTenantId() })),
      stream: ({ params }) => params.id ? store.vatCodeService.list(params.id) : of([]),
    }),
  })),
  withComputed(store => ({
    rows: computed(() => store.rowsResource.value() ?? []),
    profiles: computed(() => store.profilesResource.value() ?? []),
    accounts: computed(() => leafAccounts(store.accountsResource.value() ?? [])),
    vatCodes: computed(() => store.vatCodesResource.value() ?? []),
    isLoading: computed(() => store.rowsResource.isLoading()),
    currentUser: computed(() => store.appStore.currentUser()),
    accountingTenantId: computed(() => store.accountingStore.accountingTenantId()),
    // The matcher pre-assigns this account; without it a linked row would keep a rule's revenue account
    // and never be revisited (revenue booked twice). '' = config not loaded or no account configured.
    receivablesAccountKey: computed(() => store.accountingStore.configLoaded() ? (store.accountingStore.config()?.receivablesAccountKey ?? '') : ''),
    // spec 1.85: debits are linked to open bills only once the payables account is known (same reason as above)
    payablesAccountKey: computed(() => store.accountingStore.configLoaded() ? (store.accountingStore.config()?.payablesAccountKey ?? '') : ''),
  })),
  withProps(store => ({
    /** okeys of the open rows whose statement does not belong to their bank account (IBAN or currency differ) */
    mismatchResource: resource({
      // undefined until both lists are there: without profiles every row would look wrong
      params: () => store.rowsResource.hasValue() && store.profilesResource.hasValue() && !store.profilesResource.isLoading()
        ? { rows: store.rows(), profiles: store.profiles() } : undefined,
      loader: ({ params }) => findAccountMismatches(params.rows, params.profiles),
    }),
  })),
  withComputed(store => ({
    accountMismatches: computed(() => store.mismatchResource.hasValue() ? store.mismatchResource.value() : new Set<string>()),
    counts: computed(() => {
      const c = { unmapped: 0, mapped: 0, posted: 0, error: 0 };
      store.rows().forEach(r => { c[r.status] = (c[r.status] ?? 0) + 1; });
      return c;
    }),
    filtered: computed(() => {
      const f = store.statusFilter();
      const p = store.profileFilter();
      const term = store.searchTerm().toLowerCase();
      const rows = store.rows().filter(r =>
        (f === 'all' || (f === 'open' ? r.status !== 'posted' : r.status === f))
        && (!p || r.bankProfileKey === p)
        && (!term || r.rawText.toLowerCase().includes(term) || r.title.toLowerCase().includes(term) || r.payee.toLowerCase().includes(term)));
      return sortBankImportRows(rows, store.sortField(), store.sortAsc());
    }),
  })),
  withMethods(store => ({
    setAccountingTenant(id: string): void { store.accountingStore.setTenant(id); },
    setStatusFilter(statusFilter: BankImportStatusFilter): void { patchState(store, { statusFilter }); },
    setProfileFilter(profileFilter: string): void { patchState(store, { profileFilter }); },
    setSearchTerm(searchTerm: string): void { patchState(store, { searchTerm }); },
    /** a click on a column header: sorts ascending, a second click on the same column reverses the order */
    sortBy(sortField: BankImportSortField): void {
      patchState(store, { sortField, sortAsc: store.sortField() === sortField ? !store.sortAsc() : true });
    },

    /** Error/warning code → user-facing text (i18n keys resolved by the store). */
    errorText(code: string): string {
      const map: Record<string, () => string> = {
        'unknown-format': store.i18n.error_unknown_format, 'no-iban': store.i18n.error_no_iban,
        'format-not-implemented': store.i18n.error_format_not_implemented, 'empty-file': store.i18n.error_empty_file,
        'not-mapped': store.i18n.post_error_not_mapped, 'period-locked': store.i18n.post_error_period_locked,
        'account-invalid': store.i18n.post_error_account_invalid, 'profile-missing': store.i18n.post_error_profile_missing,
        'unbalanced': store.i18n.post_error_unbalanced, 'fee-exceeds-amount': store.i18n.post_error_fee_exceeds_amount,
        'split-invalid': store.i18n.post_error_split_invalid,
      };
      return (map[code] ?? store.i18n.post_error_unknown)();
    },

    warningText(w: ParsedWarning): string {
      const map: Record<ParsedWarning['code'], () => string> = {
        'line-skipped': store.i18n.warning_line_skipped, 'saldo-mismatch': store.i18n.warning_saldo_mismatch,
        'iban-mismatch': store.i18n.warning_iban_mismatch, 'currency-mismatch': store.i18n.warning_currency_mismatch,
        'rule-regex-invalid': store.i18n.warning_rule_regex_invalid,
      };
      return `${w.lineNo ? w.lineNo + ': ' : ''}${map[w.code]()}${w.detail ? ' (' + w.detail + ')' : ''}`;
    },
  })),
  withMethods(store => ({
    /**
     * One statement file → its import rows, one bank profile per IBAN and currency (created on the fly).
     * `error` = user-facing reason the file was skipped (unreadable, or the profile dialog was cancelled).
     */
    async rowsFromFile(file: File): Promise<{ rows: BankImportRowModel[]; parsed: number; warnings: ParsedWarning[]; error?: string }> {
      const accountingTenantId = store.accountingTenantId();
      const tenantId = store.appStore.tenantId();
      let statement;
      try {
        // a PDF (Swissquote) is turned into one text line per visual line first; CSV is read as is
        statement = parseStatement(isPdfFile(file) ? await extractPdfLines(await file.arrayBuffer()) : await file.text());
      } catch (e) {
        const code = e instanceof BankImportError ? e.code : 'unknown-format';
        const detail = e instanceof BankImportError ? e.detail : '';
        return { rows: [], parsed: 0, warnings: [], error: `${store.errorText(code)} ${detail}`.trim() };
      }

      // One profile per currency: a CSV carries one currency, a Swissquote PDF one section per currency
      // under the same IBAN, each needing its own ledger account (spec §4.10).
      const currencies = [...new Set(statement.rows.map(r => r.currency || statement.currency))];
      const all: BankImportRowModel[] = [];
      for (const currency of currencies.length ? currencies : [statement.currency]) {
        const rows = statement.rows.filter(r => (r.currency || statement.currency) === currency);
        // profile by IBAN (and currency), or create one. A file without an account number (legacy ZKB
        // layout, Yuh, GKB) maps to the tenant's only profile of that format; with none or several, the
        // treasurer picks/enters the IBAN.
        let profile = statement.iban
          ? await store.profileService.findByIban(accountingTenantId, statement.iban, currency)
          : await store.profileService.findSingleByFormat(accountingTenantId, statement.format);
        if (!profile) {
          const proposal = new BankProfileModel(tenantId, accountingTenantId);
          proposal.format = statement.format;
          proposal.iban = statement.iban;
          proposal.bankName = statement.bankName;
          proposal.currency = currency;
          profile = await store.profileStore.openEdit(proposal, false);
          if (!profile?.okey) return { rows: [], parsed: 0, warnings: [], error: store.i18n.import_cancelled() };
        }
        const iban = statement.iban || profile.iban;
        const keys = await computeImportKeys(rows.map(r => ({ iban, date: r.date, amount: r.amount, bankReference: r.bankReference, rawText: r.rawText })));
        const ctx = { tenantId, accountingTenantId, bankProfileKey: profile.okey, sourceFileName: file.name,
          importedBy: store.currentUser()?.okey ?? '', importedAt: getTodayStr(DateFormat.StoreDateTime) };
        all.push(...toImportRows({ ...statement, rows }, keys, ctx));
      }
      return { rows: all, parsed: statement.rows.length, warnings: statement.warnings };
    },

    /**
     * §6.2. The file dialog must open inside the user gesture — no await before pickMultipleFiles().
     * Several statement files at once: a file that cannot be read is skipped and named in the summary,
     * the others are imported. Returns the number of new rows (0 when cancelled, failed or all duplicates).
     */
    async importFiles(): Promise<number> {
      const files = await store.uploadService.pickMultipleFiles(BANK_IMPORT_MIMETYPES);
      if (files.length === 0) return 0;
      const accountingTenantId = store.accountingTenantId();
      const all: BankImportRowModel[] = [];
      const failures: string[] = [];
      const fileWarnings: string[] = [];
      let parsed = 0;
      for (const file of files) {
        const result = await this.rowsFromFile(file);
        if (result.error) { failures.push(`${file.name}: ${result.error}`); continue; }
        parsed += result.parsed;
        all.push(...result.rows);
        const prefix = files.length > 1 ? `${file.name} ` : '';
        fileWarnings.push(...result.warnings.map(w => prefix + store.warningText(w)));
      }
      if (failures.length === files.length) {
        await store.alertService.confirm(failures.join('\n'));
        return 0;
      }

      // rules, duplicates — overlapping statements (or a file picked twice) carry the same rows, so the
      // batch is deduplicated by its own keys too, not only against the stored rows
      const batchKeys = new Set<string>();
      const unique = all.filter(r => {
        if (batchKeys.has(r.importKey)) return false;
        batchKeys.add(r.importKey);
        return true;
      });
      const existing = await store.rowService.existingKeys(accountingTenantId, [...batchKeys]);
      const fresh = unique.filter(r => !existing.has(r.importKey));
      const rules = await store.ruleService.listOnce(accountingTenantId);
      const { rows: ruled, invalidRuleKeys } = applyRules(fresh, rules);
      // credits that quote an open invoice's QR reference are linked after the rules, so the link wins.
      // Only with a known receivables account; otherwise the rows stay unlinked and "Regeln anwenden" links them later.
      const receivablesAccountKey = store.receivablesAccountKey();
      let invoices: InvoiceModel[] = [];
      let invoicesFailed = false;
      if (receivablesAccountKey) {
        try {
          invoices = await store.invoiceService.listPayableWithReference(accountingTenantId);
        } catch (ex) {
          // the import must not die over the optional matching: proceed without it and say so in the summary
          console.error('BankImportStore.importFiles -> invoices unreadable:', ex);
          invoicesFailed = true;
        }
      }
      const { rows: invoiceMatched, matched } = receivablesAccountKey
        ? matchInvoicePayments(ruled, invoices, { titlePrefix: store.i18n.invoice_payment_title(), receivablesAccountKey })
        : { rows: ruled, matched: 0 };
      // debits that pay an open bill (spec 1.85 phase 2), after the invoices; only with a known payables account
      const { bills, billsFailed } = await this.readOpenBills(accountingTenantId);
      const { rows: mapped, matched: billsMatched } = store.payablesAccountKey()
        ? matchBillPayments(invoiceMatched, bills, { titlePrefix: store.i18n.bill_payment_title(), payablesAccountKey: store.payablesAccountKey() })
        : { rows: invoiceMatched, matched: 0 };
      if (mapped.length > 0) {
        const ok = await store.rowService.createMany(mapped);
        if (!ok) {
          store.rowsResource.reload();
          await store.alertService.confirm(store.i18n.create_error());
          return 0;
        }
      }
      store.rowsResource.reload();

      const warnings = [...fileWarnings, ...invalidRuleKeys.map(k => store.warningText({ code: 'rule-regex-invalid', lineNo: 0, detail: k }))];
      const summary = [
        ...failures,
        `${store.i18n.import_summary_parsed()}: ${parsed}`,
        `${store.i18n.import_summary_new()}: ${mapped.length}`,
        `${store.i18n.import_summary_duplicates()}: ${all.length - fresh.length}`,
        `${store.i18n.import_summary_mapped()}: ${mapped.filter(r => r.status === 'mapped').length}`,
        `${store.i18n.import_summary_unmapped()}: ${mapped.filter(r => r.status === 'unmapped').length}`,
        invoicesFailed ? store.i18n.import_summary_invoices_failed() : `${store.i18n.import_summary_invoices()}: ${matched}`,
        ...(store.payablesAccountKey() ? [billsFailed ? store.i18n.import_summary_bills_failed() : `${store.i18n.import_summary_bills()}: ${billsMatched}`] : []),
        ...(warnings.length ? [`${store.i18n.import_summary_warnings()}:`, ...warnings] : []),
      ].join('\n');
      await store.alertService.confirm(`${store.i18n.import_summary_title()}\n${summary}`);
      return mapped.length;
    },

    /** "Regeln anwenden": re-run the rules over every open row of the tenant and persist the changes. */
    async applyRulesToOpenRows(): Promise<void> {
      try {
        const rules = await store.ruleService.listOnce(store.accountingTenantId());
        const open = store.rows().filter(r => r.status === 'unmapped' || r.status === 'mapped');
        const { rows: ruled } = applyRules(open, rules);
        // invoices issued after the import still get linked here; the matcher's output is what is persisted.
        // Only with a known receivables account (see importFiles).
        const receivablesAccountKey = store.receivablesAccountKey();
        let invoices: InvoiceModel[] = [];
        let invoicesFailed = false;
        if (receivablesAccountKey) {
          try {
            invoices = await store.invoiceService.listPayableWithReference(store.accountingTenantId());
          } catch (ex) {
            console.error('BankImportStore.applyRulesToOpenRows -> invoices unreadable:', ex);
            invoicesFailed = true;
          }
        }
        const invoiceMatched = receivablesAccountKey
          ? matchInvoicePayments(ruled, invoices, { titlePrefix: store.i18n.invoice_payment_title(), receivablesAccountKey }).rows
          : ruled;
        const { bills, billsFailed } = await this.readOpenBills(store.accountingTenantId());
        const rows = store.payablesAccountKey()
          ? matchBillPayments(invoiceMatched, bills, { titlePrefix: store.i18n.bill_payment_title(), payablesAccountKey: store.payablesAccountKey() }).rows
          : invoiceMatched;
        const changed = rows.filter((r, i) => r.status !== open[i].status || r.ruleKey !== open[i].ruleKey || r.title !== open[i].title || r.accountKey !== open[i].accountKey
          || r.invoiceKey !== open[i].invoiceKey || (r.billKey ?? '') !== (open[i].billKey ?? '') || r.paymentReference !== open[i].paymentReference || r.vatCodeKey !== open[i].vatCodeKey
          || (r.splits?.length ?? 0) !== (open[i].splits?.length ?? 0));
        const ok = changed.length === 0 ? true : await store.rowService.updateMany(changed);
        store.rowsResource.reload();
        if (!ok) { await store.alertService.confirm(store.i18n.update_error()); return; }
        const failedNote = [invoicesFailed ? store.i18n.import_summary_invoices_failed() : '', billsFailed ? store.i18n.import_summary_bills_failed() : '']
          .filter((t) => !!t).join(' ');
        await store.alertService.showToast(failedNote ? `${store.i18n.apply_rules_conf()} ${failedNote}` : store.i18n.apply_rules_conf());
      } catch (ex) {
        console.error('BankImportStore.applyRulesToOpenRows -> ERROR:', ex);
        store.rowsResource.reload();
        await store.alertService.confirm(store.errorText('unknown'));
      }
    },

    /** "Buchen": all mapped rows of the current filter, or the given keys; chunked at 100. */
    async post(rowKeys?: string[]): Promise<void> {
      const keys = rowKeys ?? store.filtered().filter(r => r.status === 'mapped').map(r => r.okey);
      if (keys.length === 0) { await store.alertService.confirm(store.i18n.post_nothing()); return; }
      try {
        const total: PostBankImportResult = { posted: 0, failed: [], unsettled: [] };
        const titles = new Map(store.rows().map(r => [r.okey, r.title]));
        for (let i = 0; i < keys.length; i += 100) {
          const res = await store.rowService.postViaFunction({ accountingTenantId: store.accountingTenantId(), rowKeys: keys.slice(i, i + 100), splitTitle: store.i18n.split_booking_title() });
          total.posted += res.posted;
          total.failed.push(...res.failed);
          total.unsettled.push(...(res.unsettled ?? []));  // ?? []: a function deployed before this field
        }
        store.rowsResource.reload();
        const lines = [
          `${store.i18n.post_summary_posted()}: ${total.posted}`,
          `${store.i18n.post_summary_failed()}: ${total.failed.length}`,
          ...total.failed.map(f => `${f.rowKey.slice(0, 8)}… ${store.errorText(f.reason)}`),
          // the booking is posted; the matched invoice stays open — the treasurer settles it by hand
          ...total.unsettled.map(u => u.billKey
            ? fill(store.i18n.post_unsettled_bill(), { bill: titles.get(u.rowKey) || u.billKey, reason: store.i18n[unsettledReasonKey(u.reason)]() })
            : fill(store.i18n.post_unsettled(), { invoice: titles.get(u.rowKey) || u.invoiceKey, reason: store.i18n[unsettledReasonKey(u.reason)]() })),
        ];
        await store.alertService.confirm(`${store.i18n.post_summary_title()}\n${lines.join('\n')}`);
      } catch (ex) {
        console.error('BankImportStore.post -> ERROR:', ex);
        store.rowsResource.reload();
        await store.alertService.confirm(store.errorText('unknown'));
      }
    },

    /** The open bills to match debits against (spec 1.85); [] without a payables account. A failed read is reported, never thrown. */
    async readOpenBills(accountingTenantId: string): Promise<{ bills: BillModel[]; billsFailed: boolean }> {
      if (!store.payablesAccountKey()) return { bills: [], billsFailed: false };
      try {
        return { bills: await store.billService.listOpen(accountingTenantId), billsFailed: false };
      } catch (ex) {
        console.error('BankImportStore.readOpenBills -> bills unreadable:', ex);
        return { bills: [], billsFailed: true };
      }
    },

    /** "Regel erstellen": propose a rule from the row (§5.3); on save re-apply rules to open rows. */
    async createRuleFrom(row: BankImportRowModel): Promise<void> {
      const saved: BankRuleModel | undefined = await store.ruleStore.openCreate(proposeBankRule(row));
      if (saved) await this.applyRulesToOpenRows();
    },

    /**
     * "Konto zuweisen": one-off title/account/VAT on this row, no rule. The title starts as the bank's
     * own text (what the list shows as Buchungstext) so it is kept unless the treasurer rewords it.
     */
    async assign(row: BankImportRowModel): Promise<void> {
      const { BankImportRowEditModal } = await import('@okr/finance-bank-import-ui');
      const seeded: BankImportRowModel = { ...row, title: row.title || row.rawText };
      const modal = await store.modalController.create({
        component: BankImportRowEditModal,
        componentProps: { row: seeded, accounts: store.accounts(), vatCodes: store.vatCodes(), currentUser: store.currentUser(),
          accountMismatch: store.accountMismatches().has(row.okey) },
      });
      await modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role !== 'confirm' || !data) return;
      const edited = { ...(data as BankImportRowModel), ruleKey: '', status: 'mapped' as const, error: '' };
      await store.rowService.update(edited, store.currentUser());
      store.rowsResource.reload();
    },

    async deleteRow(row: BankImportRowModel): Promise<void> {
      if (row.status === 'posted') return;
      await store.rowService.delete(row);
      store.rowsResource.reload();
    },

    /** "Buchung öffnen": the journal of the accounting tenant (the booking is found by its number/title). */
    async openBooking(row: BankImportRowModel): Promise<void> {
      if (!row.bookingKey) return;
      await store.router.navigate(['/accounting', store.accountingTenantId(), 'journal', 'journal-context']);
    },
  })),
);

/** Everything `BankImportStore` needs outside the import list — e.g. the journal's "Bankauszug importieren". */
export const BANK_IMPORT_PROVIDERS = [BankImportStore, BankProfileStore, BankRuleStore];
