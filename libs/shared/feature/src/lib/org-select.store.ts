import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { OrgModel, UserModel, WorkrelCollection, WorkrelModel } from '@okr/shared-models';
import { chipMatches, getSystemQuery, nameMatches } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { AppStore } from './app.store';
import { SHARED_FEATURE_I18N_KEYS, SharedFeatureI18n } from './select-i18n';

export type OrgSelectState = {
  searchTerm: string;
  currentUser: UserModel | undefined;
  selectedTag: string;
  /** Load the work relationships, to offer the persons who work for an org (`workrels`). */
  withContacts: boolean;
};

export const orgInitialState: OrgSelectState = {
  searchTerm: '',
  currentUser: undefined,
  selectedTag: '',
  withContacts: false,
};

export const OrgSelectStore = signalStore(
  withState(orgInitialState),
  withProps(() => ({
    firestoreService: inject(FirestoreService),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    i18n: inject(I18nService).translateAll(SHARED_FEATURE_I18N_KEYS) as SharedFeatureI18n
  })),

  withProps((store) => ({
    // the whole tenant once, with the query of WorkrelService.list(): one listener, whatever number of orgs is opened
    workrelsResource: rxResource({
      params: () => ({ withContacts: store.withContacts(), tenantId: store.appStore.tenantId() }),
      stream: ({ params }) => params.withContacts
        ? store.firestoreService.searchData<WorkrelModel>(WorkrelCollection, getSystemQuery(params.tenantId), 'name', 'asc')
        : of([] as WorkrelModel[]),
    }),
  })),

  withComputed((store) => {
    return {
      workrels: computed(() => store.workrelsResource.value() ?? []),
      orgs: computed(() => store.appStore.allOrgs()),
      isLoading: computed(() => store.appStore.isReferenceDataLoading())
    }
  }),

  withComputed((store) => {
    return {
      orgsCount: computed(() => store.orgs()?.length ?? 0), 
      filteredOrgs: computed(() => 
        store.orgs()?.filter((org: OrgModel) => 
          nameMatches(org.index, store.searchTerm()) &&
          chipMatches(org.tags, store.selectedTag()))
      )
    }
  }),

  withMethods((store) => {
    return {
      setCurrentUser(currentUser: UserModel | undefined) {
        patchState(store, { currentUser });
      },

      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      setWithContacts(withContacts: boolean) {
        patchState(store, { withContacts });
      }
    }
  }),
);
