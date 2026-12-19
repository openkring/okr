import { computed, inject, Injectable } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { combineLatest, map, of, startWith, timer } from 'rxjs';

import { SecurityEventService } from '@okr/security-event-data-access';
import {
  filterSecurityEvents, newSecurityEventFilter, openSeverityCounts, SECURITY_EVENT_I18N_KEYS, SECURITY_EVENT_PAGE_I18N_KEYS,
  SECURITY_LOCK_WAIT_MS, SecurityEventFilter, SecurityEventI18n, SecurityEventPageI18n, SecurityFilterValue,
  securityLockBanner, securityLockErrorKey, securityLockResultKey, SecurityLockState, securityLockStateOf,
} from '@okr/security-event-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import type { SecurityEventModel, SecurityEventStatus, SecurityEventType, SecuritySeverity } from '@okr/shared-models';
import { resourceParams, showToast } from '@okr/shared-util-angular';
import { fill, getFullName, isOperator } from '@okr/shared-util-core';

/**
 * The operator page «Betreiber › Sicherheit» (spec 1.228 §6.2): the security events of every tenant, newest
 * first, with filters and the header counts of open high/medium events. Operator only — for anybody else the
 * store opens no query and the page shows a notice (Firestore refuses the read anyway).
 */
export const _SecurityEventStore = signalStore(
  withState({
    filter: newSecurityEventFilter(),
    isSettingLock: false,
  }),
  withProps(() => ({
    appStore: inject(AppStore),
    securityEventService: inject(SecurityEventService),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(SECURITY_EVENT_PAGE_I18N_KEYS) as SecurityEventPageI18n,
    labels: {
      type: store.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.type),
      severity: store.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.severity),
      status: store.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.status),
      action: store.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.action),
      rule: store.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.rule),
    } as SecurityEventI18n,
    isOperator: computed(() => isOperator(store.appStore.currentUser())),
  })),
  withProps((store) => ({
    // the server part of the filter only: type and search are applied on the client, without a new query
    eventsResource: rxResource({
      params: resourceParams(() => {
        if (!store.isOperator()) return undefined;
        const { status, severity, from, to } = store.filter();
        return { status, severity, from, to };
      }),
      stream: ({ params }) => params ? store.securityEventService.list(params) : of([] as SecurityEventModel[]),
    }),
    openResource: rxResource({
      params: resourceParams(() => store.isOperator() ? true : undefined),
      stream: ({ params }) => params ? store.securityEventService.listOpen() : of([] as SecurityEventModel[]),
    }),
    // live: an automatic lock shows up without a reload; evaluated again when the wait for the server is over
    lockResource: rxResource({
      params: resourceParams(() => store.isOperator() ? true : undefined),
      stream: ({ params }) => params
        ? combineLatest([
          store.securityEventService.lock().pipe(startWith(undefined)),
          timer(SECURITY_LOCK_WAIT_MS).pipe(map(() => SECURITY_LOCK_WAIT_MS), startWith(0)),
        ]).pipe(map(([snapshot, ageMs]) => securityLockStateOf(snapshot, ageMs)))
        : of<SecurityLockState>({ kind: 'loading' }),
    }),
  })),
  withComputed((store) => ({
    events: computed(() => store.eventsResource.value() ?? []),
    filteredEvents: computed(() => filterSecurityEvents(store.eventsResource.value() ?? [], store.filter())),
    openCounts: computed(() => openSeverityCounts(store.openResource.value() ?? [])),
    isLoading: computed(() => store.eventsResource.isLoading() && !store.eventsResource.hasValue()),
  })),
  withComputed((store) => ({
    openCountsText: computed(() => fill(store.i18n.open_counts(), {
      high: String(store.openCounts().high), medium: String(store.openCounts().medium),
    })),
    lockBanner: computed(() => securityLockBanner(
      store.lockResource.value() ?? { kind: 'loading' },
      store.i18n,
      (id) => (store.labels.rule as Record<string, () => string>)[id]?.(),
      // the only account at hand: there is no user list on this page
      (uid) => {
        const user = store.appStore.currentUser();
        return user && uid === store.appStore.fbUser()?.uid ? getFullName(user.firstName, user.lastName) : '';
      },
    )),
  })),
  withMethods((store) => ({
    setSeverity(severity: SecurityFilterValue<SecuritySeverity>): void {
      patchState(store, { filter: { ...store.filter(), severity } });
    },
    setType(type: SecurityFilterValue<SecurityEventType>): void {
      patchState(store, { filter: { ...store.filter(), type } });
    },
    setStatus(status: SecurityFilterValue<SecurityEventStatus>): void {
      patchState(store, { filter: { ...store.filter(), status } });
    },
    setFrom(from: string): void {
      patchState(store, { filter: { ...store.filter(), from } });
    },
    setTo(to: string): void {
      patchState(store, { filter: { ...store.filter(), to } });
    },
    setSearchTerm(searchTerm: string): void {
      patchState(store, { filter: { ...store.filter(), searchTerm } });
    },
    setFilter(filter: SecurityEventFilter): void {
      patchState(store, { filter });
    },

    /** Locks every client write of the project, or opens them again, after a confirmation with a reason. */
    async setLock(readOnly: boolean): Promise<void> {
      if (!store.isOperator() || store.isSettingLock()) return;
      patchState(store, { isSettingLock: true });
      try {
        const { SecurityLockModal } = await import('@okr/security-event-ui');
        const modal = await store.modalController.create({ component: SecurityLockModal, componentProps: { readOnly } });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<{ reason: string }>();
        if (role !== 'confirm' || !data?.reason) return;
        const { changed } = await store.securityEventService.setLock({ readOnly, reason: data.reason });
        // longer without a change: the text explains that the reason was not stored
        await showToast(store.toastController, store.i18n[securityLockResultKey(readOnly, changed)](), changed ? undefined : 8000);
      } catch (error) {
        console.error('SecurityEventStore.setLock', error);
        await showToast(store.toastController, store.i18n[securityLockErrorKey(error)]());
      } finally {
        patchState(store, { isSettingLock: false });
      }
    },

    /** Opens the detail of an event (row tap, or the deep link `/operator/security/:eventKey`). */
    async openDetail(eventKey: string): Promise<void> {
      if (!store.isOperator() || !eventKey) return;
      // dynamic: keeps the detail (history, activity timeline) out of the list's chunk
      const { SecurityEventDetailModal } = await import('./security-event-detail.modal');
      const modal = await store.modalController.create({
        component: SecurityEventDetailModal,
        componentProps: { eventKey },
        cssClass: 'modal-wide',
      });
      await modal.present();
      await modal.onDidDismiss();
    },
  })),
);

@Injectable()
export class SecurityEventStore extends _SecurityEventStore {
  constructor() {
    super();
  }
}
