import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { DocumentService } from '@okr/content-document-data-access';
import { FolderService } from '@okr/content-folder-data-access';
import { albumImageConfig, IMAGE_PICKER_I18N_KEYS, isAlbumImage, matchesAlbumSearch, newestFirst } from '@okr/content-image-picker-util';
import { I18nService } from '@okr/shared-i18n';
import { AppStore } from '@okr/shared-feature';
import { DocumentModel, ImageConfig, OrgModel, PersonModel } from '@okr/shared-models';
import { resourceParams } from '@okr/shared-util-angular';
import { getFullName, ImageAudience, mayOfferPortrait } from '@okr/shared-util-core';

import { toggleChecked } from './document-browser.store';

export type AlbumTab = 'person' | 'logo' | 'icon' | 'images';

/** How many album images the grid reveals per infinite-scroll step. */
export const ALBUM_PAGE_SIZE = 60;

type AlbumState = {
  multiple: boolean;
  /** the most images a multiple pick may check; undefined = no limit */
  max: number | undefined;
  audience: ImageAudience;
  tab: AlbumTab;
  searchTerm: string;
  visibleCount: number;
  /** keys of the checked album images, in pick order (multiple mode) */
  checked: string[];
};

const initialState: AlbumState = {
  multiple: false,
  max: undefined,
  audience: 'public',
  tab: 'person',
  searchTerm: '',
  visibleCount: ALBUM_PAGE_SIZE,
  checked: [],
};

/**
 * The configs of the checked album images in pick order. Resolved against ALL documents (not the
 * searched subset), so a checked image that a later search hides is still added.
 */
export function resolveChecked(keys: string[], docs: DocumentModel[]): ImageConfig[] {
  const byKey = new Map(docs.filter(isAlbumImage).map((d) => [d.okey, d]));
  return keys.flatMap((key) => {
    const doc = byKey.get(key);
    return doc ? [albumImageConfig(doc)] : [];
  });
}

const contains = (text: string, term: string): boolean => text.toLowerCase().includes(term.trim().toLowerCase());

export const ImageAlbumStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    documentService: inject(DocumentService),
    folderService: inject(FolderService),
    i18n: inject(I18nService).translateAll({ ...IMAGE_PICKER_I18N_KEYS, cancel: '@cancel' }),
  })),
  withProps((store) => ({
    // loaded on the first visit of the Bilder tab only
    documentsResource: rxResource({
      params: resourceParams(() => (store.tab() === 'images' ? store.appStore.tenantId() : undefined)),
      stream: () => store.documentService.list().pipe(map(newestFirst)),
    }),
    foldersResource: rxResource({
      params: resourceParams(() => (store.tab() === 'images' ? store.appStore.tenantId() : undefined)),
      stream: () => store.folderService.list(),
    }),
  })),
  withComputed((store) => ({
    isLoading: computed(() => store.documentsResource.isLoading()),
    /** persons whose privacy settings allow their portrait in this audience, matching the search */
    persons: computed((): PersonModel[] =>
      store.appStore.allPersons().filter((p: PersonModel) =>
        mayOfferPortrait(p.usageImages, store.audience()) &&
        contains(getFullName(p.firstName, p.lastName), store.searchTerm()))),
    /** organisations (logos carry no portrait privacy), matching the search */
    orgs: computed((): OrgModel[] =>
      store.appStore.allOrgs().filter((o: OrgModel) => contains(o.name, store.searchTerm()))),
    folderNames: computed(() => new Map((store.foldersResource.value() ?? []).map((f) => [f.okey, f.name] as [string, string]))),
  })),
  withComputed((store) => ({
    albumDocuments: computed(() =>
      (store.documentsResource.value() ?? []).filter((d) =>
        isAlbumImage(d) && matchesAlbumSearch(d, store.searchTerm(), store.folderNames()))),
  })),
  withComputed((store) => ({
    visibleDocuments: computed(() => store.albumDocuments().slice(0, store.visibleCount())),
    hasMore: computed(() => store.albumDocuments().length > store.visibleCount()),
    /** the checked images as configs, in pick order */
    checkedConfigs: computed((): ImageConfig[] => resolveChecked(store.checked(), store.documentsResource.value() ?? [])),
    /** true once a multiple pick has reached `max`: further images can no longer be checked */
    isFull: computed(() => store.max() !== undefined && store.checked().length >= (store.max() ?? 0)),
  })),
  withMethods((store) => ({
    init(multiple: boolean, audience: ImageAudience, max?: number): void {
      patchState(store, { multiple, audience, max });
    },
    setTab(tab: AlbumTab): void {
      patchState(store, { tab, searchTerm: '', visibleCount: ALBUM_PAGE_SIZE });
    },
    setSearchTerm(searchTerm: string): void {
      patchState(store, { searchTerm, visibleCount: ALBUM_PAGE_SIZE });
    },
    showMore(): void {
      patchState(store, { visibleCount: store.visibleCount() + ALBUM_PAGE_SIZE });
    },
    toggle(key: string): void {
      patchState(store, { checked: toggleChecked(store.checked(), key, store.max()) });
    },
    clearChecked(): void {
      patchState(store, { checked: [] });
    },
  })),
);
