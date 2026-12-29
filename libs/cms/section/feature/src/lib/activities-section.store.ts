import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { ModalController } from '@ionic/angular';
import { of } from 'rxjs';
import { map } from 'rxjs/operators';

import { AppStore } from '@okr/shared-feature';
import { ActivitiesConfig, ActivityCollection, ActivityModel } from '@okr/shared-models';
import { addDuration, DateFormat, getSystemQuery, getTodayStr, hasRole } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { ActivityService } from '@okr/activity-data-access';
import { ACTIVITY_STATS_DAYS } from '@okr/activity-util';
import { ActivityViewModal } from '@okr/activity-feature';
import { SECTION_I18N_KEYS } from '@okr/cms-section-util';
import { resourceParams } from '@okr/shared-util-angular';


export type ActivitiesSectionState = {
  maxItems: number | undefined;
};

const initialState: ActivitiesSectionState = {
  maxItems: undefined,
};

export const ActivitiesSectionStore = signalStore(
  withState(initialState),
  withProps(() => ({
    activityService: inject(ActivityService),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    i18n: inject(I18nService).translateAll(SECTION_I18N_KEYS)
  })),
  withProps((store) => ({
    activitiesResource: rxResource({
      params: resourceParams(() => ({
        currentUser: store.appStore.currentUser(),
        tenantId: store.appStore.env.tenantId,
        maxItems: store.maxItems(),
      })),
      stream: ({ params }) => {
        // the log is admin-only in firestore.rules: do not send a query that is denied
        if (!hasRole('admin', params.currentUser)) return of([] as ActivityModel[]);
        // a section shows the recent entries only: never stream the tenant's whole log
        const query = getSystemQuery(params.tenantId);
        const from = addDuration(getTodayStr(DateFormat.StoreDate), { days: -ACTIVITY_STATS_DAYS }) + '000000';
        query.push({ key: 'timestamp', operator: '>=', value: from });
        return store.appStore.firestoreService.searchData<ActivityModel>(
          ActivityCollection, query, 'timestamp', 'desc'
        ).pipe(
          map(activities => params.maxItems !== undefined ? activities.slice(0, params.maxItems) : activities)
        );
      },
    }),
  })),

  withComputed((state) => ({
    currentUser: computed(() => state.appStore.currentUser()),
    isLoading: computed(() => state.activitiesResource.isLoading()),
    activities: computed(() => state.activitiesResource.value() ?? []),
  })),

  withMethods((store) => ({
    setConfig(config: ActivitiesConfig | undefined): void {
      patchState(store, { maxItems: config?.maxItems });
    },

    reload(): void {
      store.activitiesResource.reload();
    },

    async view(activity: ActivityModel): Promise<void> {
      const modal = await store.modalController.create({
        component: ActivityViewModal,
        componentProps: { activity },
      });
      await modal.present();
    },
  }))
);
