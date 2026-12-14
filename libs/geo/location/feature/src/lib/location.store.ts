import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { of } from 'rxjs';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AppStore } from '@okr/shared-feature';
import { CategoryListModel, LocationModel } from '@okr/shared-models';
import { chipMatches, nameMatches } from '@okr/shared-util-core';
import { AlertService, copyToClipboard } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';
import { MapViewModal } from '@okr/shared-ui';

import { LocationConversionService, LocationService } from '@okr/location-data-access';
import { isLocation } from '@okr/location-util';

import { LOCATION_I18N_KEYS, LocationI18n } from '@okr/location-util';
export type { LocationI18n };

function zoomForBounds(latSpan: number, lngSpan: number): number {
  const span = Math.max(latSpan, lngSpan);
  if (span === 0) return 15;
  return Math.min(15, Math.max(1, Math.round(Math.log2(360 / span)) - 1));
}

export type LocationState = {
  searchTerm: string;
  selectedTag: string;
  selectedType: string;
  /** browse the shared place hierarchy (spec 1.229) instead of the tenant's list */
  sharedMode: boolean;
  /** the drill-down path inside the shared hierarchy, top first; empty = the continents */
  sharedPath: LocationModel[];
};

export const initialState: LocationState = {
  searchTerm: '',
  selectedTag: '',
  selectedType: 'all',
  sharedMode: false,
  sharedPath: [],
};

export const LocationStore = signalStore(
  withState(initialState),
  withProps(() => ({
    locationService: inject(LocationService),
    locationConversionService: inject(LocationConversionService),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(LOCATION_I18N_KEYS),
    locationsResource: rxResource({
      stream: () => {
        return store.locationService.list();
      }
    })
  })),
  withProps((store) => ({
    /** the shared places on the current level of the hierarchy; undefined while the filter is off */
    sharedResource: rxResource({
      params: () => store.sharedMode() ? (store.sharedPath().at(-1)?.okey ?? '') : undefined,
      stream: ({ params }) => params === undefined ? of(undefined)
        : params === '' ? store.locationService.listShared('continent') : store.locationService.listChildren(params),
    })
  })),

  withComputed((store) => {
    return {
      locations: computed(() => store.locationsResource.value()),
      locationsCount: computed(() => (store.sharedMode() ? store.sharedResource.value() : store.locationsResource.value())?.length ?? 0),
      filteredLocations: computed(() => store.sharedMode()
        ? store.sharedResource.value()?.filter((location: LocationModel) => nameMatches(location.name, store.searchTerm()))
        : store.locationsResource.value()?.filter((location: LocationModel) => 
          nameMatches(location.index, store.searchTerm()) &&
          nameMatches(location.type, store.selectedType()) &&
          chipMatches(location.tags, store.selectedTag()))
      ), 
      currentUser: computed(() => store.appStore.currentUser()),
      tenantId: computed(() => store.appStore.tenantId()),
      isLoading: computed(() => store.sharedMode() ? store.sharedResource.isLoading() : store.locationsResource.isLoading()),
    };
  }),

  withMethods((store) => {
    return {
      reset() {
        patchState(store, initialState);
        store.locationsResource.reload();
      },

      /******************************** setters (filter) ******************************************* */
      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedType(selectedType: string) {
        patchState(store, { selectedType });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      /** the «Gemeinsame Orte» chip: browse the shared hierarchy from the continents down */
      toggleSharedMode() {
        patchState(store, { sharedMode: !store.sharedMode(), sharedPath: [] });
      },

      /** open a shared place: its children are listed next */
      drillInto(place: LocationModel) {
        patchState(store, { sharedPath: [...store.sharedPath(), place] });
      },

      /** one level up in the shared hierarchy */
      drillUp() {
        patchState(store, { sharedPath: store.sharedPath().slice(0, -1) });
      },

      /******************************** getters ******************************************* */
      getTags(): string {
        return store.appStore.getTags('location');
      },

      getTypes(): CategoryListModel {
        return store.appStore.getCategory('location_type');
      },

      /******************************* actions *************************************** */
      async add(readOnly = true): Promise<void> {
        const location = new LocationModel(store.appStore.tenantId());
        await this.edit(location, readOnly);
      },

      async edit(location: LocationModel, readOnly = true): Promise<void> {
        const { LocationEditModal } = await import('./location-edit.modal');
        const modal = await store.modalController.create({
          component: LocationEditModal,
          componentProps: {
            location: location,
            currentUser: store.currentUser(),
            readOnly
          }
        });
        modal.present();
        const { data, role } = await modal.onDidDismiss();
        if (role === 'confirm' && data) {
          if (isLocation(data, store.appStore.tenantId())) {
            // best-effort enrichment: a conversion failure must not block saving the location
            try {
              await store.locationConversionService.convert(data);  // address string comes from AddressModel (not yet wired)
              if (!data.address?.length) {
                data.address = data.name;
              }
            } catch (error) {
              console.warn('LocationStore.edit: location conversion failed, saving without enrichment', error);
              await store.alertService.showToast(store.i18n.convert_error());
            }
            if (data.okey?.length > 0) {
              await store.locationService.update(data, store.currentUser());
            } else {
              await store.locationService.create(data, store.currentUser());
            }
          }
        }
        store.locationsResource.reload();
      },

      async convert(location: LocationModel): Promise<void> {
        try {
          await store.locationConversionService.convert(location);
        } catch (error) {
          console.warn('LocationStore.convert: location conversion failed, saving without enrichment', error);
          await store.alertService.showToast(store.i18n.convert_error());
        }
        await store.locationService.update(location, store.currentUser());
      },

      async delete(location: LocationModel, readOnly = true): Promise<void> {
        if (readOnly) return;
        await store.locationService.delete(location, store.currentUser());
        this.reset();
      },

      async export(type: string): Promise<void> {
        console.log(`LocationListStore.export(${type}) is not yet implemented.`);
      },

      async showOnMap(location?: LocationModel): Promise<void> {
        if (location) { // show a single location as the center of the map
          const modal = await store.modalController.create({
            component: MapViewModal,
            cssClass: ['modal-wide', 'modal-fixed-height'],
            componentProps: {
              title: location.name,
              center: {
                lat: location.latitude,
                lng: location.longitude,
                title: location.name,
                what3words: location.what3words,
                distance: location.distance,
              },
              zoom: 15
            }
          });
          modal.present();
          await modal.onWillDismiss();
        } else {
          const locations = (store.filteredLocations() ?? [])
            .filter(l => l.latitude !== 0 || l.longitude !== 0);
          if (locations.length === 0) return;

          const center = locations.find(l => l.okey === store.appStore.tenantId()) ?? locations[0];
          const lats = locations.map(l => l.latitude);
          const lngs = locations.map(l => l.longitude);
          const latSpan = Math.max(...lats) - Math.min(...lats);
          const lngSpan = Math.max(...lngs) - Math.min(...lngs);
          const otherMarkers = locations
            .filter(l => l.okey !== center.okey)
            .map(l => ({ lat: l.latitude, lng: l.longitude, title: l.name, what3words: l.what3words, distance: l.distance }));

          const modal = await store.modalController.create({
            component: MapViewModal,
            cssClass: ['modal-wide', 'modal-fixed-height'],
            componentProps: {
              title: store.i18n.locations(),
              center: { lat: center.latitude, lng: center.longitude, title: center.name, what3words: center.what3words, distance: center.distance },
              markers: otherMarkers,
              zoom: zoomForBounds(latSpan, lngSpan)
            }
          });
          modal.present();
          await modal.onWillDismiss();
        }

      },

      async copy(location: LocationModel, isW3w = true): Promise<void> {
        const value = isW3w ? location.what3words : location.latitude + ', ' + location.longitude
        await copyToClipboard(value);
        await store.alertService.showToast(store.i18n.copy_conf());
      },

      getTitleLabel(readOnly: boolean, key?: string): string {
        if (readOnly) {
          return store.i18n.view();
        }
        if (key && key.length > 0) {
          return store.i18n.update();
        } else {
          return store.i18n.create();
        }
      },
  }})
);
