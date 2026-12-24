import { computed, inject } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { rxResource } from '@angular/core/rxjs-interop';
import { from } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { LocationModel, UserModel } from '@okr/shared-models';
import { chipMatches, nameMatches, spokenMatches } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { LocationService, PlaceIndexService } from '@okr/location-data-access';
import { PlaceIndexEntry, omitKnownPlaces, placesForType } from '@okr/location-util';
import { AppStore } from './app.store';
import { SHARED_FEATURE_I18N_KEYS, SharedFeatureI18n } from './select-i18n';

export const MIN_CUSTOM_SEARCH_LENGTH = 4;
export const MAX_SHARED_HITS = 10;
export const MAX_FIT_ZOOM = 16;
export const FIT_PADDING: [number, number] = [32, 32];

export function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function normalizeForCompare(value: string): string {
  return normalizeWhitespace(value).toLowerCase();
}

export function hasValidCoordinates(l: LocationModel): boolean {
  return Number.isFinite(l.latitude) && Number.isFinite(l.longitude)
    && !(l.latitude === 0 && l.longitude === 0)
    && Math.abs(l.latitude) <= 90 && Math.abs(l.longitude) <= 180;
}

export type LocationSelectState = {
  searchTerm: string;
  currentUser: UserModel | undefined;
  type: string;
  allowCustom: boolean;
  /** Compare the term as a spoken one (spokenMatches): accents, hyphens and word breaks do not count. */
  voice: boolean;
  showMap: boolean;
  mapTag: string | undefined;
  viewMode: 'list' | 'map';
};

export const locationInitialState: LocationSelectState = {
  searchTerm: '',
  currentUser: undefined,
  type: 'logbuch',
  allowCustom: false,
  voice: false,
  showMap: false,
  mapTag: undefined,
  viewMode: 'list',
};

export const LocationSelectStore = signalStore(
  withState(locationInitialState),
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    locationService: inject(LocationService),
    placeIndex: inject(PlaceIndexService),
    i18n: inject(I18nService).translateAll(SHARED_FEATURE_I18N_KEYS) as SharedFeatureI18n
  })),

  withProps((store) => ({
    locationsResource: rxResource({
      params: () => ({
        currentUser: store.appStore.currentUser(),
        type: store.type()
      }),
      stream: ({ params }) => {
        return store.locationService.list(params.type, 'distance', 'asc');
      }
    })
  })),

  withProps((store) => ({
    // places of the shared hierarchy (city, region ...) come from the static index, never from list()
    sharedHitsResource: rxResource({
      params: () => store.searchTerm(),
      stream: ({ params }) => from(store.placeIndex.search(params, MAX_SHARED_HITS)),
    })
  })),

  withComputed((store) => ({
    isLoading: computed(() => store.locationsResource.isLoading()),
    locations: computed(() => store.locationsResource.value() ?? []),
    // a trip destination (type 'logbuch') is no city: shared places follow the same type rule as the tenant chips
    sharedHits: computed((): PlaceIndexEntry[] => placesForType(omitKnownPlaces(store.sharedHitsResource.value() ?? [], store.locationsResource.value() ?? []), store.type()))
  })),

  withComputed((store) => ({
    locationsCount: computed(() => store.locations()?.length ?? 0),
    filteredLocations: computed(() =>
      store.locations()?.filter((location: LocationModel) =>
        (store.voice() ? spokenMatches : nameMatches)(location.index, store.searchTerm()) &&
        chipMatches(location.type, store.type()))
    ),
    customLabel: computed(() => normalizeWhitespace(store.searchTerm())),
    hasExactMatch: computed(() => {
      const q = normalizeForCompare(store.searchTerm());
      return store.locations().some(l => normalizeForCompare(l.name) === q);
    }),
  })),

  withComputed((store) => ({
    showCustomEntry: computed(() =>
      store.allowCustom()
      && store.customLabel().length >= MIN_CUSTOM_SEARCH_LENGTH
      && !store.hasExactMatch()
    ),
    mappableLocations: computed(() =>
      (store.filteredLocations() ?? [])
        .filter(hasValidCoordinates)
        .filter(l => {
          const tag = store.mapTag();
          return tag == null || chipMatches(l.tags, tag);
        })
    ),
  })),

  withMethods((store) => ({
    setCurrentUser(currentUser: UserModel | undefined) {
      patchState(store, { currentUser });
    },
    setSearchTerm(searchTerm: string) {
      patchState(store, { searchTerm });
    },
    setType(type: string) {
      patchState(store, { type });
    },
    setAllowCustom(allowCustom: boolean) {
      patchState(store, { allowCustom });
    },
    setVoice(voice: boolean) {
      patchState(store, { voice });
    },
    setShowMap(showMap: boolean) {
      patchState(store, { showMap });
    },
    setMapTag(mapTag: string | undefined) {
      patchState(store, { mapTag });
    },
    setViewMode(viewMode: 'list' | 'map') {
      patchState(store, { viewMode });
    },
  })),
);
