import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { FolderCollection, FolderModel } from '@okr/shared-models';
import { debugItemLoaded, debugListLoaded, getSystemQuery, nameMatches } from '@okr/shared-util-core';
import { AlertService, navigateByUrl } from '@okr/shared-util-angular';

import { OfflineFolderService } from '@okr/content-document-data-access';
import { DOCUMENT_I18N_KEYS } from '@okr/content-document-util';
import { FolderService } from '@okr/content-folder-data-access';
import { buildFolderTreeRows, FOLDER_I18N_KEYS, newFolderModel } from '@okr/content-folder-util';

// Inline import to avoid circular dependency (same lib)
import { FolderEditModal } from './folder-edit.modal';

export type FolderState = {
  folderKey: string;
  searchTerm: string;
};

const initialState: FolderState = {
  folderKey: '',
  searchTerm: '',
};

export const FolderStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    folderService: inject(FolderService),
    i18nService: inject(I18nService),
    router: inject(Router),
    offlineFolders: inject(OfflineFolderService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(FOLDER_I18N_KEYS),
    // the offline folder labels (spec 1.237) are the document list's, so both screens say the same
    offlineI18n: store.i18nService.translateAll({
      pin: DOCUMENT_I18N_KEYS.offline_pin,
      unpin: DOCUMENT_I18N_KEYS.offline_unpin,
      confirm: DOCUMENT_I18N_KEYS.offline_confirm,
      refuse: DOCUMENT_I18N_KEYS.offline_refuse,
      ok: DOCUMENT_I18N_KEYS.ok,
    }),
  })),
  withProps((store) => ({
    foldersResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: ({ params }) =>
        store.firestoreService.searchData<FolderModel>(
          FolderCollection, getSystemQuery(store.appStore.tenantId()), 'name', 'asc'
        ).pipe(debugListLoaded<FolderModel>('FolderStore.folders', params.currentUser)),
    }),

    folderResource: rxResource({
      params: () => ({ folderKey: store.folderKey(), currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => {
        const key = params.folderKey;
        if (!key) return new Observable<FolderModel>(() => { /* no-op: never emits while no key is set */ });
        return store.folderService.read(key).pipe(
          debugItemLoaded('FolderStore.folder', params.currentUser)
        );
      },
    }),
  })),

  withComputed((state) => ({
    folders: computed(() => state.foldersResource.value() ?? []),
    isLoading: computed(() => state.foldersResource.isLoading()),
    folder: computed(() => state.folderResource.value()),
    currentUser: computed(() => state.appStore.currentUser()),
    tenantId: computed(() => state.appStore.tenantId()),
  })),

  withComputed((state) => ({
    filteredFolders: computed(() =>
      state.folders().filter(f => nameMatches(f.index, state.searchTerm()))
    ),
    // Parent-first hierarchy; a matching subfolder keeps its ancestors visible as context.
    folderRows: computed(() =>
      buildFolderTreeRows(state.folders(), f => nameMatches(f.index, state.searchTerm()))
    ),
  })),

  withMethods((store) => ({
    setFolderKey(folderKey: string) { patchState(store, { folderKey }); },
    setSearchTerm(searchTerm: string) { patchState(store, { searchTerm }); },

    reload() {
      store.foldersResource.reload();
      store.folderResource.reload();
    },

    /**
     * Open the folder in the file browser (spec 1.189), not the album: the album is a photo
     * presentation, a folder of protocols or invoices is a list of files.
     */
    async open(folder: FolderModel): Promise<void> {
      if (!folder.okey) return;
      await navigateByUrl(store.router, `/document/f:${encodeURIComponent(folder.okey)}/c-documents`);
    },

    async add(): Promise<void> {
      const currentUser = store.currentUser();
      if (!currentUser) return;
      const folder = newFolderModel(store.tenantId());
      await this.edit(folder, false);
    },

    async edit(folder: FolderModel, readOnly = true): Promise<void> {
      const modal = await store.modalController.create({
        component: FolderEditModal,
        componentProps: {
          folder,
          currentUser: store.currentUser(),
          readOnly,
        }
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data && !readOnly) {
        if (data.okey?.length === 0) {
          await store.folderService.create(data, store.currentUser());
        } else {
          await store.folderService.update(data, store.currentUser());
        }
        this.reload();
      }
    },

    async delete(folder?: FolderModel): Promise<void> {
      if (!folder) return;
      const result = await store.alertService.confirm(store.i18n.delete_confirm(), true);
      if (result === true) {
        await store.folderService.delete(folder, store.currentUser());
        this.reload();
      }
    },
  })),
);
