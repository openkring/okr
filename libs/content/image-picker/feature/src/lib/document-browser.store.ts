import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { DocumentService } from '@okr/content-document-data-access';
import { FolderService } from '@okr/content-folder-data-access';
import { groupByFolder, IMAGE_PICKER_I18N_KEYS, isBrowsableDocument, matchesAlbumSearch, newestFirst } from '@okr/content-image-picker-util';
import { I18nService } from '@okr/shared-i18n';
import { AppStore } from '@okr/shared-feature';
import { DocumentModel } from '@okr/shared-models';
import { resourceParams } from '@okr/shared-util-angular';

type DocumentBrowserState = {
  multiple: boolean;
  /** the most documents a multiple pick may check; undefined = no limit */
  max: number | undefined;
  searchTerm: string;
  /** keys of the checked documents, in pick order (multiple mode) */
  checked: string[];
};

const initialState: DocumentBrowserState = {
  multiple: false,
  max: undefined,
  searchTerm: '',
  checked: [],
};

/** The content documents the browser offers (see isBrowsableDocument) that match the search. */
export function browsableDocuments(docs: DocumentModel[], term: string, folderNames: Map<string, string>): DocumentModel[] {
  return docs.filter((d) => isBrowsableDocument(d) && matchesAlbumSearch(d, term, folderNames));
}

/** Checks or unchecks `key`; a new check is ignored once `max` documents are checked. */
export function toggleChecked(checked: string[], key: string, max?: number): string[] {
  if (checked.includes(key)) return checked.filter((k) => k !== key);
  if (max !== undefined && checked.length >= max) return checked;
  return [...checked, key];
}

/**
 * The checked documents in pick order. Resolved against ALL browsable documents (not the searched
 * subset), so a checked document that a later search hides is still returned.
 */
export function resolveCheckedDocuments(keys: string[], docs: DocumentModel[]): DocumentModel[] {
  const byKey = new Map(docs.filter(isBrowsableDocument).map((d) => [d.okey, d]));
  return keys.flatMap((key) => {
    const doc = byKey.get(key);
    return doc ? [doc] : [];
  });
}

export const DocumentBrowserStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    documentService: inject(DocumentService),
    folderService: inject(FolderService),
    i18n: inject(I18nService).translateAll({ ...IMAGE_PICKER_I18N_KEYS, cancel: '@cancel' }),
  })),
  withProps((store) => ({
    // tenant-scoped through DocumentService / FolderService (getSystemQuery(tenantId))
    documentsResource: rxResource({
      params: resourceParams(() => store.appStore.tenantId()),
      stream: () => store.documentService.list().pipe(map(newestFirst)),
    }),
    foldersResource: rxResource({
      params: resourceParams(() => store.appStore.tenantId()),
      stream: () => store.folderService.list(),
    }),
  })),
  withComputed((store) => ({
    isLoading: computed(() => store.documentsResource.isLoading()),
    folderNames: computed(() => new Map((store.foldersResource.value() ?? []).map((f) => [f.okey, f.name] as [string, string]))),
  })),
  withComputed((store) => ({
    documents: computed(() => browsableDocuments(store.documentsResource.value() ?? [], store.searchTerm(), store.folderNames())),
  })),
  withComputed((store) => ({
    groups: computed(() => groupByFolder(store.documents(), store.folderNames())),
    /** the checked documents, in pick order */
    checkedDocuments: computed((): DocumentModel[] => resolveCheckedDocuments(store.checked(), store.documentsResource.value() ?? [])),
    /** true once a multiple pick has reached `max`: further documents can no longer be checked */
    isFull: computed(() => store.max() !== undefined && store.checked().length >= (store.max() ?? 0)),
  })),
  withMethods((store) => ({
    init(multiple: boolean, max: number | undefined): void {
      patchState(store, { multiple, max });
    },
    setSearchTerm(searchTerm: string): void {
      patchState(store, { searchTerm });
    },
    toggle(key: string): void {
      patchState(store, { checked: toggleChecked(store.checked(), key, store.max()) });
    },
    clearChecked(): void {
      patchState(store, { checked: [] });
    },
  })),
);
