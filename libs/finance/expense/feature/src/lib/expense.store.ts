import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { combineLatest, firstValueFrom, map, of } from 'rxjs';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { captureException } from '@sentry/angular';

import { ENV } from '@okr/shared-config';
import { AiConsentService, AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { hasRole, sanitizeFileName } from '@okr/shared-util-core';
import { showToast } from '@okr/shared-util-angular';
import { AddressModel, ExpenseModel, PersonModelName } from '@okr/shared-models';

import { AddressService } from '@okr/subject-address-data-access';
import { UploadService } from '@okr/avatar-data-access';

import { AccountService } from '@okr/finance-account-data-access';
import { VatCodeService } from '@okr/finance-vat-code-data-access';
import { ProjectService } from '@okr/project-project-data-access';
import { ExpenseService } from '@okr/finance-expense-data-access';
import {
  chfToCents, EXPENSE_I18N_KEYS, ExpenseFormValue, ExpenseI18n, ExpenseSortField,
  EXPENSE_STATE_CATEGORY_NAME, filterExpenses, getExpenseTransferCategory, mergeExpenses, normalizeIban, sortExpenses,
} from '@okr/finance-expense-util';

export type SubmitStep = 'idle' | 'iban' | 'upload' | 'saving' | 'done' | 'error';

export type ExpenseListId = 'all' | 'my';

/** submitError when createExpense refused a 'member' expense because the member has no IBAN on file. */
export const MEMBER_NO_IBAN = 'member-no-iban';

/** submitError when a receipt could not be uploaded; the expense created for it was deleted again. */
export const UPLOAD_FAILED = 'upload-failed';

/** submitError when a receipt could not be uploaded AND the empty expense could not be deleted. */
const UPLOAD_CLEANUP_FAILED = 'upload-cleanup-failed';

export type { ExpenseI18n };

export interface ExpenseState {
  submitStep: SubmitStep;
  submitError: string;
  listId: ExpenseListId;
  searchTerm: string;
  /** 'all' or an ExpenseStatus */
  selectedState: string;
  /** 'all' or an ExpenseTransferTo */
  selectedTransfer: string;
  sortField: ExpenseSortField;
  sortAsc: boolean;
}

export const ExpenseStore = signalStore(
  withState<ExpenseState>({
    submitStep: 'idle', submitError: '', listId: 'my',
    // newest first — creationDateTime descending is what the Firestore query already returns
    searchTerm: '', selectedState: 'all', selectedTransfer: 'all', sortField: 'date', sortAsc: false,
  }),
  withProps(() => ({
    env:                     inject(ENV),
    appStore:                inject(AppStore),
    aiConsentService:        inject(AiConsentService),
    modalController:         inject(ModalController),
    alertController:         inject(AlertController),
    toastController:         inject(ToastController),
    addressService:          inject(AddressService),
    uploadService:           inject(UploadService),
    expenseService:          inject(ExpenseService),
    accountService:          inject(AccountService),
    vatCodeService:          inject(VatCodeService),
    projectService:          inject(ProjectService),
    i18nService:             inject(I18nService),
  })),
  withProps(store => ({
    i18n: store.i18nService.translateAll(EXPENSE_I18N_KEYS),
    expensesResource: rxResource({
      // Signals read inside `stream` are NOT tracked — the list must react to `listId`
      // (set from the route input after construction) and to the user, so both belong here.
      params: () => ({ user: store.appStore.currentUser(), listId: store.listId() }),
      stream: ({ params }) => {
        if (!params.user) return of<ExpenseModel[]>([]);
        // 'all' shows every expense (treasurer view); 'my' the current user's own, plus the
        // 'member' expenses a treasurer entered for them (they are the payee, not the author).
        // The rules deny the unfiltered 'all' query below treasurer/admin, so anyone else
        // reaching expense/all gets their own list instead of a permission error.
        const isTreasurer = hasRole('treasurer', params.user) || hasRole('admin', params.user);
        if (params.listId === 'all' && isTreasurer) return store.expenseService.listAll();
        const own = store.expenseService.listForUser(params.user.okey);
        const personKey = params.user.personKey ?? '';
        if (!personKey) return own;
        return combineLatest([own, store.expenseService.listForPayee(personKey)]).pipe(
          map(([mine, asPayee]) => mergeExpenses(mine, asPayee)));
      },
    }),
  })),
  withComputed(store => ({
    expenses:    computed(() => store.expensesResource.value() ?? []),
    /** DB-owned (categories collection, tenants ['system']); the item names are fixed. */
    stateCategory:    computed(() => store.appStore.getCategory(EXPENSE_STATE_CATEGORY_NAME)),
    transferCategory: computed(() => getExpenseTransferCategory(store.env.tenantId)),
    /**
     * full name → person key, for the submitter avatar on the 'all' list. The expense only
     * carries `userId` (the users/{uid} doc id) and the stamped `userName`; `users` is not
     * tenant-readable, so the person is resolved by name from the AppStore's person cache.
     * Names that are not unique are dropped — a wrong face is worse than the placeholder.
     */
    personKeyByName: computed(() => {
      const byName = new Map<string, string>();
      const ambiguous = new Set<string>();
      for (const p of store.appStore.allPersons()) {
        const name = `${p.firstName} ${p.lastName}`.trim().toLowerCase();
        if (name.length === 0) continue;
        if (byName.has(name)) ambiguous.add(name); else byName.set(name, p.okey);
      }
      for (const name of ambiguous) byName.delete(name);
      return byName;
    }),
    isLoading:   computed(() => store.expensesResource.isLoading()),
    currentUser: computed(() => store.appStore.currentUser()),
    tenantId:    computed(() => store.env.tenantId),
    canSubmit:   computed(() => store.submitStep() === 'idle' || store.submitStep() === 'error'),
    submitLabel: computed(() => {
      const step = store.submitStep();
      const i = store.i18n;
      switch (step) {
        case 'iban':    return i.submit_iban();
        case 'upload':  return i.submit_upload();
        case 'saving':  return i.submit_saving();
        case 'done':    return i.submit_done();
        case 'error':   return i.submit_error();
        default:        return '';
      }
    }),
  })),
  withComputed(store => ({
    filteredExpenses: computed(() => sortExpenses(
      filterExpenses(store.expenses(), {
        searchTerm: store.searchTerm(),
        status:     store.selectedState(),
        transferTo: store.selectedTransfer(),
      }),
      store.sortField(), store.sortAsc()
    )),
  })),
  withMethods(store => ({
    /** The avatar key of an expense's submitter, '' when the person cannot be resolved. */
    avatarKey(expense: ExpenseModel): string {
      // createExpense stamps personKey since 2026-09-02; the name lookup covers older expenses
      if (expense.personKey) return `${PersonModelName}.${expense.personKey}`;
      const key = store.personKeyByName().get((expense.userName ?? '').trim().toLowerCase());
      return key ? `${PersonModelName}.${key}` : '';
    },

    setSearchTerm(searchTerm: string): void {
      patchState(store, { searchTerm });
    },

    setSelectedState(selectedState: string): void {
      patchState(store, { selectedState });
    },

    setSelectedTransfer(selectedTransfer: string): void {
      patchState(store, { selectedTransfer });
    },

    /** Click on a sortable column header: same column toggles the direction, a new one starts descending. */
    setSort(sortField: ExpenseSortField): void {
      patchState(store, {
        sortAsc: store.sortField() === sortField ? !store.sortAsc() : false,
        sortField,
      });
    },

    async openDetail(expense: ExpenseModel): Promise<void> {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { ExpenseDetailModal } = await import('./expense-detail.modal') as any;
      const modal = await store.modalController.create({
        component: ExpenseDetailModal,
        componentProps: { expense },
      });
      await modal.present();
    },

    /** Treasurer edit. Dynamic import: the modal must not import this store back (circular). */
    async editExpense(expense: ExpenseModel): Promise<void> {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { ExpenseEditModal } = await import('./expense-edit.modal') as any;
      const modal = await store.modalController.create({
        component: ExpenseEditModal,
        componentProps: { expense },
      });
      await modal.present();
      const { role } = await modal.onDidDismiss();
      if (role === 'confirm') store.expensesResource.reload();
    },

    async deleteExpense(expense: ExpenseModel): Promise<void> {
      const alert = await store.alertController.create({
        header: store.i18n.action_delete(),
        message: store.i18n.delete_confirm(),
        buttons: [
          { text: store.i18n.action_cancel(), role: 'cancel' },
          { text: store.i18n.action_delete(), role: 'destructive' },
        ],
      });
      await alert.present();
      const { role } = await alert.onDidDismiss();
      if (role !== 'destructive') return;
      try {
        await store.expenseService.deleteViaFunction(expense.okey);
        store.expensesResource.reload();
      } catch (e) {
        console.error('ExpenseStore.deleteExpense failed', e);
        await showToast(store.toastController, store.i18n.delete_error());
      }
    },

    async redoOcr(expense: ExpenseModel): Promise<void> {
      try {
        await store.expenseService.redoOcrViaFunction(expense.okey);
        store.expensesResource.reload();
        await showToast(store.toastController, store.i18n.redo_conf());
      } catch (e) {
        console.error('ExpenseStore.redoOcr failed', e);
        await showToast(store.toastController, store.i18n.redo_error());
      }
    },

    async openBooking(expense: ExpenseModel): Promise<void> {
      if (!expense.bookingKey) return;
      // The modal names accounts, VAT codes and projects from its inputs: the journal passes its own
      // lists, here they are loaded for the EXPENSE's book (we are outside the accounting shell).
      const acct = expense.accountingTenantId ?? '';
      const [booking, lines, accounts, vatCodes, projects] = await Promise.all([
        store.expenseService.readBooking(expense.bookingKey),
        store.expenseService.listBookingLines(expense.bookingKey),
        acct ? store.accountService.listOnce(acct) : Promise.resolve([]),
        acct ? store.vatCodeService.listOnce(acct) : Promise.resolve([]),
        store.projectService.listAllOnce(),
      ]);
      if (!booking) return;
      const { BookingEditModal } = await import('@okr/finance-booking-feature');
      const modal = await store.modalController.create({
        component: BookingEditModal,
        componentProps: {
          booking, lines: lines ?? [], readOnly: true, currentUser: store.appStore.currentUser(),
          accounts, vatCodes, projects, locale: store.appStore.appConfig()?.locale || 'de-ch',
        },
      });
      await modal.present();
    },

    setListId(listId: ExpenseListId): void {
      patchState(store, { listId });
    },

    resetSubmit(): void {
      patchState(store, { submitStep: 'idle', submitError: '' });
    },

    async submit(formValue: ExpenseFormValue, files: File[]): Promise<void> {
      if (files.length === 0) return;
      const currentUser = store.currentUser();
      if (!currentUser) return;

      const tenantId = store.tenantId();
      // Addresses are linked to the person via 'person.<key>' (modelType-prefixed), not the user.
      const addressParentKey = `${PersonModelName}.${currentUser.personKey}`;

      let newAddressKey: string | undefined;
      let expenseKey: string | undefined;

      patchState(store, { submitStep: 'iban' });
      // The uploaded receipts are read with Google's AI: ask before the upload. Without consent they are not read.
      await store.aiConsentService.ensure();

      // Step 1 — IBAN (only for transfers to the employee; 'issuer' transfers need no IBAN here)
      try {
        const normalizedIban = normalizeIban(formValue.iban ?? '');
        if (formValue.transferTo === 'me' && normalizedIban.length > 0) {
          const existingIbans = await firstValueFrom(store.addressService.listBankAccounts(addressParentKey));
          // Avoid duplicates: only create a bank-account address if the (normalized) IBAN is not
          // already stored on the person. Coalesce a.iban — legacy docs may miss the field.
          const alreadyExists = existingIbans.some(a => normalizeIban(a.iban ?? '') === normalizedIban);
          if (!alreadyExists) {
            // A newly entered IBAN is stored as a bank-account address on the user's person,
            // becoming the favorite only if the person has none yet.
            const addr = new AddressModel(tenantId);
            addr.addressChannel = 'bankaccount';
            addr.iban = normalizedIban;
            addr.parentKey = addressParentKey;
            addr.isFavorite = !existingIbans.some(a => a.isFavorite);
            newAddressKey = await store.addressService.create(addr, currentUser);
          }
        }
      } catch (e) {
        console.error('[expense-submit] IBAN step failed', e);
        patchState(store, { submitStep: 'error', submitError: 'IBAN step failed' });
        return;
      }

      // Step 2 — Persist the expense first, so its key can correlate the OCR upload. The
      // 'expenses' collection is CF-write-only: creation goes through the 'createExpense'
      // callable (it derives accountingTenantId server-side and owns the initial 'processing'
      // status) instead of a direct client SDK write.
      patchState(store, { submitStep: 'saving' });
      try {
        expenseKey = await store.expenseService.createViaFunction({
          tenantId,
          abstract:     formValue.abstract,
          amountTotal:  chfToCents(formValue.amountCHF),
          currency:     formValue.currency,
          transferTo:   formValue.transferTo,
          iban:         formValue.transferTo === 'me' ? normalizeIban(formValue.iban) : '',
          // 'member': createExpense stamps the member as payee and reads their favorite IBAN
          memberKey:    formValue.transferTo === 'member' ? formValue.memberKey : '',
          accountKey:   formValue.accountKey,
          costCenterId: formValue.costCenterId,
          note:         formValue.note,
          receiptCount: files.length,
        });
        if (!expenseKey) throw new Error('ExpenseModel creation failed');
      } catch (e) {
        console.error('[expense-submit] Save step failed', e);
        if (newAddressKey) await compensateAddress(store.addressService, newAddressKey, currentUser);
        const noIban = (e as { details?: { reason?: string } })?.details?.reason === MEMBER_NO_IBAN;
        patchState(store, { submitStep: 'error', submitError: noIban ? MEMBER_NO_IBAN : 'Save step failed' });
        return;
      }

      // Step 3 — Upload receipts to the OCR path; the pipeline extracts + books them.
      patchState(store, { submitStep: 'upload' });
      try {
        for (const file of files) {
          const storagePath = `tenant/${tenantId}/ocr/expense/${expenseKey}/${sanitizeFileName(file.name)}`;
          const downloadUrl = await store.uploadService.uploadFile(file, storagePath, file.name);
          if (!downloadUrl) throw new Error('Upload returned no URL for ' + file.name);
        }
      } catch (e) {
        console.error('[expense-submit] Upload step failed', e);
        // An expense without its receipts is useless to the treasurer, and every retry would add
        // another one: delete it through the CF, which cancels its review task too.
        const deleted = await compensateExpense(store.expenseService, expenseKey);
        if (newAddressKey) await compensateAddress(store.addressService, newAddressKey, currentUser);
        patchState(store, { submitStep: 'error', submitError: deleted ? UPLOAD_FAILED : UPLOAD_CLEANUP_FAILED });
        store.expensesResource.reload();
        return;
      }

      patchState(store, { submitStep: 'done' });
      store.expensesResource.reload();
    },
  }))
);

/** Delete the expense of a failed submit; false when that failed as well (reported to Sentry). */
async function compensateExpense(expenseService: ExpenseService, expenseKey: string): Promise<boolean> {
  try {
    await expenseService.deleteViaFunction(expenseKey);
    return true;
  } catch (e) {
    captureException(e, { tags: { expenseSubmit: 'cleanup' }, extra: { expenseKey } });
    return false;
  }
}

async function compensateAddress(
  addressService: AddressService,
  addressKey: string,
  currentUser: Parameters<typeof addressService.delete>[1]
): Promise<void> {
  try {
    const addr = await firstValueFrom(addressService.read(addressKey));
    if (addr) await addressService.delete(addr, currentUser);
  } catch { /* best-effort */ }
}
