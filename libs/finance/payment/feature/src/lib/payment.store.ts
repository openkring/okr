import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { of } from 'rxjs';
import { ModalController } from '@ionic/angular';
import { signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AppStore } from '@okr/shared-feature';
import { downloadTextFile } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';
import { PaymentModel, PaymentOrderModel } from '@okr/shared-models';

import { AccountService } from '@okr/finance-account-data-access';
import { AccountingStore } from '@okr/finance-accounting-feature';
import { PaymentOrderService, PaymentService } from '@okr/finance-payment-data-access';
import { PAYMENT_I18N_KEYS, PaymentI18n } from '@okr/finance-payment-util';

import { PaymentOrderEditModal } from '@okr/finance-payment-ui';

export const PaymentStore = signalStore(
  withState({}),
  withProps(() => ({
    paymentOrderService: inject(PaymentOrderService),
    paymentService: inject(PaymentService),
    accountService: inject(AccountService),
    accountingStore: inject(AccountingStore),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    i18nService: inject(I18nService),
  })),
  withProps(store => ({
    i18n: store.i18nService.translateAll(PAYMENT_I18N_KEYS),
    ordersResource: rxResource({
      params: () => ({
        currentUser: store.appStore.currentUser(),
        accountingTenantId: store.accountingStore.accountingTenantId(),
      }),
      // Guard on currentUser: the real-time listener must not fire while auth is
      // unresolved (cold mobile load / token refresh after tab resume), or the
      // Firestore rules see request.auth == null and return permission-denied.
      stream: ({ params }) =>
        params.currentUser && params.accountingTenantId
          ? store.paymentOrderService.list(params.accountingTenantId)
          : of([]),
    }),
    // the debit (own bank) account picker in the edit modal
    accountsResource: rxResource({
      params: () => ({
        currentUser: store.appStore.currentUser(),
        accountingTenantId: store.accountingStore.accountingTenantId(),
      }),
      stream: ({ params }) =>
        params.currentUser && params.accountingTenantId
          ? store.accountService.list(params.accountingTenantId)
          : of([]),
    }),
  })),
  withComputed(store => ({
    orders: computed(() => store.ordersResource.value() ?? []),
    accounts: computed(() => store.accountsResource.value() ?? []),
    isLoading: computed(() => store.ordersResource.isLoading()),
    currentUser: computed(() => store.appStore.currentUser()),
    currentUserKey: computed(() => store.appStore.currentUser()?.okey ?? ''),
    isReadOnly: computed(() => store.accountingStore.isExternallyManaged()),
    accountingTenantId: computed(() => store.accountingStore.accountingTenantId()),
  })),
  withMethods(store => ({
    async openCreate(): Promise<void> {
      if (store.isReadOnly()) return;
      const order = new PaymentOrderModel(store.appStore.tenantId(), store.accountingTenantId());
      order.createdBy = store.currentUserKey();
      await this.openEdit(order, false);
    },

    async openEdit(order: PaymentOrderModel, readOnly = true): Promise<void> {
      const modal = await store.modalController.create({
        component: PaymentOrderEditModal,
        componentProps: { order, readOnly, currentUser: store.currentUser(), accounts: store.accounts() },
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data) {
        const o = data as PaymentOrderModel;
        // The rules require createdBy == caller uid on every order write. Saving is how a
        // treasurer "prepares" (takes over) an order; the four-eyes check needs another approver.
        o.createdBy = store.currentUserKey();
        if (o.okey?.length > 0) {
          await store.paymentOrderService.update(o, store.currentUser() ?? undefined);
        } else {
          await store.paymentOrderService.create(o, store.currentUser() ?? undefined);
        }
        store.ordersResource.reload();
      }
    },

    /** Returns the ApproveBlocker the server reported, or '' on success. */
    async approve(order: PaymentOrderModel): Promise<string> {
      try {
        await store.paymentOrderService.approve(order.okey);
        store.ordersResource.reload();
        return '';
      } catch (err: unknown) {
        return (err as { message?: string }).message ?? 'error';
      }
    },

    async downloadPain001(order: PaymentOrderModel): Promise<void> {
      const xml = await store.paymentOrderService.generatePain001(order.okey);
      await downloadTextFile(xml, `${order.messageId || order.okey}.xml`, { feature: 'finance', pii: true });
      store.ordersResource.reload();
    },

    /** Saves the pain.001 stored on a transmitted order again — no callable, no status change. */
    async downloadStoredPain001(order: PaymentOrderModel): Promise<void> {
      await downloadTextFile(order.pain001Xml ?? '', `${order.messageId || order.okey}.xml`, { feature: 'finance', pii: true });
    },

    async confirmPayment(payment: PaymentModel): Promise<void> {
      await store.paymentService.update({ ...payment, needsReview: false }, store.currentUser() ?? undefined);
    },
  }))
);
