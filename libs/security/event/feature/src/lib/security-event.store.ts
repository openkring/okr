import { computed, inject, Injectable } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { SecurityEventService } from '@okr/security-event-data-access';
import {
  filterSecurityEvents, newSecurityEventFilter, openSeverityCounts, SECURITY_EVENT_I18N_KEYS, SECURITY_EVENT_PAGE_I18N_KEYS,
  SecurityEventFilter, SecurityEventI18n, SecurityEventPageI18n, SecurityFilterValue,
} from '@okr/security-event-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import type { SecurityEventModel, SecurityEventStatus, SecurityEventType, SecuritySeverity } from '@okr/shared-models';
import { resourceParams } from '@okr/shared-util-angular';
import { fill, isOperator } from '@okr/shared-util-core';

/**
 * The operator page «Betreiber › Sicherheit» (spec 1.228 §6.2): the security events of every tenant, newest
 * first, with filters and the header counts of open high/medium events. Operator only — for anybody else the
 * store opens no query and the page shows a notice (Firestore refuses the read anyway).
 */
export const _SecurityEventStore = signalStore(
  withState({
    filter: newSecurityEventFilter(),
  }),
  withProps(() => ({
    appStore: inject(AppStore),
    securityEventService: inject(SecurityEventService),
    modalController: inject(ModalController),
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
