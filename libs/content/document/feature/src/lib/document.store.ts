import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, isPlatform, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { firstValueFrom, Observable, of } from 'rxjs';

import { NAME_LENGTH } from '@okr/shared-constants';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { CategoryListModel, DocumentCollection, DocumentModel, DocumentModelName, FolderModel } from '@okr/shared-models';
import { chipMatches, debugItemLoaded, debugListLoaded, fileName, getFileHash, getSystemQuery, getTodayStr, nameMatches } from '@okr/shared-util-core';
import { confirm, AppNavigationService, downloadFile, okrPrompt, saveFile, showToast } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';

import { DocumentService, OfflineFolderService } from '@okr/content-document-data-access';
import { buildUploadedDocument, canDeleteDocumentDirectly, contentDocumentPath, DOCUMENT_I18N_KEYS, documentMatchesNamePattern, documentVersions, isLooseDocument, isRootListId, matchesAnyTag, matchesAnyType, MimeClass, mimeMatches, nextDocumentVersion, planDocumentLinks, planUpload, uploadSkipMessage } from '@okr/content-document-util';
import { FolderService } from '@okr/content-folder-data-access';
import { canWriteFolderDirectly, FOLDER_I18N_KEYS, FolderI18n, inheritMembersMayUpload, newFolderModel, descendantFolderKeys, rootFolders } from '@okr/content-folder-util';
import { UploadService } from '@okr/avatar-data-access';

import { DocumentEditModal } from './document-edit.modal';

export type DocumentState = {
  documentKey: string;
  listId: string;
  /**
   * The group whose files segment this list renders, '' outside a GroupView. Group admins
   * delete through the `deleteGroupContent` Cloud Function, which needs the group key to
   * verify admin-ship — firestore.rules cannot check it (see `canWriteFolderDirectly`).
   */
  groupKey: string;

  // filters
  searchTerm: string;
  selectedTag: string;
  selectedType: string;
  selectedSource: string;
  /** coarse file-class filter (?mime=image,pdf); empty means "no filter" */
  mimeFilter: MimeClass[];

  // preset filters of a view (spec 1.189 §3.3): applied before the filter bar, never shown in it
  presetTypes: string[];
  /** comma-separated; ANY of them matches */
  presetTags: string;
  /** glob on file name or title */
  namePattern: string;
  /** also list the files of every folder below the current one */
  recursive: boolean;
  /** the folder a locked view starts at ('' = not locked); the breadcrumb and sidebar start there */
  lockFolderKey: string;
};

/** The preset part of a view, as `setPresets` takes it. */
export type DocumentPresets = Pick<DocumentState, 'presetTypes' | 'presetTags' | 'namePattern' | 'recursive' | 'lockFolderKey'>;

export const initialState: DocumentState = {
  documentKey: '',
  listId: '',
  groupKey: '',
  searchTerm: '',
  selectedTag: '',
  selectedType: 'all',
  selectedSource: 'all',
  mimeFilter: [],
  presetTypes: [],
  presetTags: '',
  namePattern: '',
  recursive: false,
  lockFolderKey: '',
};

export const DocumentStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    appNavigationService: inject(AppNavigationService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    documentService: inject(DocumentService),
    folderService: inject(FolderService),
    uploadService: inject(UploadService),
    i18nService: inject(I18nService),
    offlineFolders: inject(OfflineFolderService)
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(DOCUMENT_I18N_KEYS),
    // the folder dialogs reuse the folder domain's own strings
    folderI18n: store.i18nService.translateAll(FOLDER_I18N_KEYS) as FolderI18n,

    documentsResource: rxResource({
      params: () => ({
        currentUser: store.appStore.currentUser()
      }),
      stream: ({params}) => {
        return store.firestoreService.searchData<DocumentModel>(DocumentCollection, getSystemQuery(store.appStore.tenantId()), 'fullPath', 'asc').pipe(
          debugListLoaded<DocumentModel>('DocumentStore.documents', params.currentUser)
        );
      }
    }),

    documentResource: rxResource({
      params: () => ({
        documentKey: store.documentKey(),
        currentUser: store.appStore.currentUser()
      }),
      stream: ({params}) => {
        const key = params.documentKey;
        if (!key || key.length === 0) return new Observable<DocumentModel>(() => { /* no-op: never emits while no key is set */ });
        return store.documentService.read(params.documentKey).pipe(
          debugItemLoaded('DocumentStore.document', params.currentUser)
        );
      }
    }),

    subfoldersResource: rxResource({
      // Gate on currentUser (the loaded UserModel) so the folders query only fires once
      // the auth token is attached. Otherwise the tenantRead() rule denies it with
      // "Missing or insufficient permissions" during the auth-restore / reconnect window.
      params: () => ({ listId: store.listId(), currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => {
        const listId = params.listId;
        if (!params.currentUser) return of<FolderModel[]>([]);
        // the virtual root (spec 1.189) shows the top-level folders of `allFoldersResource` (see `subFolders`)
        if (!listId.startsWith('f:')) return of<FolderModel[]>([]);
        return store.folderService.listByParent(listId.substring(2));
      }
    }),

    // Every folder of the tenant: the root view, recursive mode, the sidebar tree and folder names
    // need the whole tree. `FolderService.list()` is one shared, cached stream.
    allFoldersResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => params.currentUser ? store.folderService.list() : of<FolderModel[]>([]),
    }),

    // The folder the list is currently filtered on (listId = 'f:<key>'), for permission checks.
    currentFolderResource: rxResource({
      params: () => ({ listId: store.listId(), currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => {
        if (!params.currentUser || !params.listId.startsWith('f:')) return of<FolderModel | undefined>(undefined);
        return store.folderService.read(params.listId.substring(2));
      }
    }),
  })),

 withComputed((state) => {
    return {
      documents: computed(() => state.documentsResource.value() ?? []),
      allFolders: computed(() => state.allFoldersResource.value() ?? []),
      subFolders: computed(() => isRootListId(state.listId())
        ? rootFolders(state.allFoldersResource.value() ?? [])
        : state.subfoldersResource.value() ?? []),
      // the okeys of every existing folder — at the root, a document in none of them is shown there
      allFolderKeys: computed(() => new Set((state.allFoldersResource.value() ?? []).map(f => f.okey))),
      currentFolder: computed(() => state.currentFolderResource.value()),
      isLoading: computed(() => state.documentsResource.isLoading() || state.subfoldersResource.isLoading()
        || (isRootListId(state.listId()) && state.allFoldersResource.isLoading())),
    }
  }),

  withComputed((state) => {
    return {
      // documents
      documentsCount: computed(() => state.documents()?.length ?? 0),
      folderDocumentCounts: computed(() => {
        const counts = new Map<string, number>();
        for (const doc of state.documents()) {
          for (const key of doc.folderKeys ?? []) {
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
        }
        return counts;
      }),
      /** folder okey → title or name, e.g. for the folder of a file in recursive mode */
      folderNames: computed(() => new Map(state.allFolders().map(f => [f.okey, f.title || f.name]))),
      /**
       * Recursive mode only: the current folder and every folder below it (all folders at the root).
       * undefined when not recursive or not inside a folder.
       */
      recursiveFolderKeys: computed((): Set<string> | undefined => {
        if (!state.recursive()) return undefined;
        const listId = state.listId();
        if (isRootListId(listId)) return state.allFolderKeys();
        if (!listId.startsWith('f:')) return undefined;
        const key = listId.substring(2);
        return new Set([key, ...descendantFolderKeys(state.allFolders(), key)]);
      }),
    };
  }),

  withComputed((state) => {
    return {
      /**
       * The preset filters of the view, then the filter bar, as one predicate. The offline list of a pinned
       * folder (spec 1.237 §7) applies it too, so search and filters work on it.
       */
      matchesViewFilters: computed(() => {
        const presetTypes = state.presetTypes();
        const presetTags = state.presetTags();
        const namePattern = state.namePattern();
        const searchTerm = state.searchTerm();
        const selectedType = state.selectedType();
        const selectedSource = state.selectedSource();
        const mimeFilter = state.mimeFilter();
        const selectedTag = state.selectedTag();
        return (document: Pick<DocumentModel, 'type' | 'tags' | 'fullPath' | 'title' | 'index' | 'source' | 'mimeType'>): boolean =>
          matchesAnyType(document.type, presetTypes) &&
          matchesAnyTag(document.tags, presetTags) &&
          documentMatchesNamePattern(document.fullPath, document.title, namePattern) &&
          nameMatches(document.index, searchTerm) &&
          nameMatches(document.type, selectedType) &&
          nameMatches(document.source, selectedSource) &&
          mimeMatches(document.mimeType, mimeFilter) &&
          chipMatches(document.tags, selectedTag);
      }),
    };
  }),

  withComputed((state) => {
    return {
      filteredDocuments: computed(() => {
        const allDocs = state.documents() ;

        // apply listId filter first
        let filtered = allDocs;
        const listId = state.listId();
        
        const recursiveKeys = state.recursiveFolderKeys();
        if (isRootListId(listId) && state.recursive()) {
          // everything below the root is every file
        } else if (recursiveKeys) {
          filtered = filtered.filter(d => (d.folderKeys ?? []).some(k => recursiveKeys.has(k)));
        } else if (isRootListId(listId)) {
          const folderKeys = state.allFolderKeys();
          filtered = filtered.filter(d => isLooseDocument(d, folderKeys));
        } else if (listId && listId !== 'all') {
          const prefix = listId.substring(0,2);
          const value = listId.substring(2);
          
          switch (prefix) {
          case 'p:': // path
            filtered = filtered.filter(d => d.fullPath.startsWith(value)) ?? [];
            break;
          case 't:': // tag
            filtered = filtered.filter(d => (d.tags ?? '').includes(value)) ?? [];
            break;
          case 'f:': // folderKey
            filtered = filtered.filter(d => (d.folderKeys ?? []).includes(value)) ?? [];
            break;
          default:
            console.warn(`DocumentStore: unknown listId prefix '${prefix}' in listId '${listId}'. Supported: p:ath t:ag f:older`);
            return allDocs;
          }
        }
        
        return filtered.filter(state.matchesViewFilters());
      }),

      // single document
      document: computed(() => state.documentResource.value()),

      // other
      currentUser: computed(() => state.appStore.currentUser()),
      tenantId: computed(() => state.appStore.tenantId()),
    };
  }),

  withMethods((store) => {
    return {
      reset() {
        patchState(store, initialState);
        this.reload();
      },

      reload() {
        store.documentsResource.reload();
        store.documentResource.reload();
        store.subfoldersResource.reload();
        store.allFoldersResource.reload();
      },
 
      /******************************** setters (filter) ******************************************* */
      setDocumentKey(documentKey: string): void {
        patchState(store, { documentKey });
      },

      setListId(listId: string) {
        patchState(store, { listId });
      },

      setGroupKey(groupKey: string) {
        patchState(store, { groupKey });
      },

      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      setSelectedType(selectedType: string) {
        patchState(store, { selectedType });
      },

      setSelectedSource(selectedSource: string) {
        patchState(store, { selectedSource });
      },

      /** The preset filters, recursive mode and folder lock of a view (spec 1.189 §3.3). */
      setPresets(presets: DocumentPresets) {
        patchState(store, presets);
      },

      /** Restrict the list to the given file classes; an empty array clears the filter. */
      setMimeFilter(mimeFilter: MimeClass[]) {
        patchState(store, { mimeFilter });
      },

      /******************************** getters ******************************************* */
      getTags(): string {
        return store.appStore.getTags(DocumentModelName);
      },

      getTypes(): CategoryListModel {
        return store.appStore.getCategory('document_type');
      },

      getSources(): CategoryListModel {
        return store.appStore.getCategory('document_source');
      },

      /******************************* actions *************************************** */
      /**
       * Add a new document:
       * 1) Let's the user pick a document from the local file system
       * 2) upload the file into Firestorage in tenant/[tenantId]/document/[hash]
       * 3) generates an initial document object in the database with attributes derived from the file
       * 4) create the document in the database
       * 5) navigate to documents details page to edit additional metadata
       */
      async add(prior?: DocumentModel): Promise<void> {
        const currentUser = store.currentUser();
        if (!currentUser) return;

        // 1+2+3) pick a file, upload to storage and create initial document object
        const document = await store.uploadService.uploadAndCreateDocument(store.appStore.tenantId());
        if (!document) return;
        const folderKey = store.listId().startsWith('f:') ? store.listId().substring(2) : undefined;
        document.folderKeys = folderKey ? [folderKey] : [];
        document.authorKey = currentUser.personKey;
        document.authorName = currentUser.firstName + ' ' + currentUser.lastName;
        if (prior) {
          document.priorVersionKey = prior.okey;
          document.version = nextDocumentVersion(prior, store.documents(), getTodayStr());  // can be changed by the user
        } else {
          document.priorVersionKey = '';
          document.version = '1.0';  // initial version, can be changed by the user
        }

        // 4) create the document in the database
        await store.documentService.create(document, currentUser);
        // 5) open edit modal
        const { DocumentEditModal } = await import('./document-edit.modal');
        const modal = await store.modalController.create({
          component: DocumentEditModal,
          componentProps: {
            document,
            currentUser,
            tagModel: DocumentModelName,
            types: store.appStore.getCategory('document_type'),
            sources: store.appStore.getCategory('document_source'),
            readOnly: false
          }
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<DocumentModel>();
        if (role === 'confirm' && data) {
          await store.documentService.update(data, currentUser);
        }
        store.documentsResource.reload();
      },

      /**
       * Pick multiple files, upload each to storage and save a DocumentModel for each.
       * All created documents are automatically assigned to the current folder (if listId = f:<key>).
       * No per-file navigation — the list reloads after all uploads complete.
       */
      async addFiles(files: File[]): Promise<void> {
        if (!files.length) return;
        const currentUser = store.currentUser();
        if (!currentUser) return;
        const tenantId = store.tenantId();
        const folderKey = store.listId().startsWith('f:') ? store.listId().substring(2) : '';
        const author = { personKey: currentUser.personKey, firstName: currentUser.firstName, lastName: currentUser.lastName };
        // skipped files, summarised in one toast after the batch
        const refused: string[] = [];
        const present: string[] = [];

        for (const file of files) {
          // the content hash is the document's key: the same content is the same document
          const hash = await getFileHash(file);
          let existing: DocumentModel | undefined | 'unreadable';
          try {
            existing = await firstValueFrom(store.documentService.read(hash));
          } catch (ex) {
            // permission-denied = the content belongs to another tenant; anything else (offline,
            // App Check) says nothing about ownership: abort this file rather than guess
            if ((ex as { code?: string })?.code !== 'permission-denied') {
              console.error(`DocumentStore.addFiles: could not read ${file.name} (${hash})`, ex);
              continue;
            }
            existing = 'unreadable';
          }
          const plan = planUpload(hash, existing, folderKey, tenantId);
          if (plan.op === 'create') {
            const fullPath = contentDocumentPath(store.tenantId(), hash, file.name);
            const downloadUrl = await store.uploadService.uploadFile(file, fullPath, file.name);
            if (!downloadUrl) continue;
            const doc = buildUploadedDocument({
              tenantId: store.tenantId(), fullPath, fileName: file.name, mimeType: file.type, size: file.size,
              hash, url: downloadUrl, folderKeys: folderKey ? [folderKey] : [], author, today: getTodayStr(),
            });
            await store.documentService.create(doc, currentUser);
          } else if (plan.op === 'addFolder' && existing && existing !== 'unreadable') {
            await store.documentService.updateFolderMembership(existing, { folderKeys: [...(existing.folderKeys ?? []), folderKey] });
          } else if (plan.op === 'restore' && existing && existing !== 'unreadable') {
            // at the virtual root (only content managers get there) the document comes back without a folder
            await store.documentService.updateFolderMembership(existing, { isArchived: false, folderKeys: folderKey ? [folderKey] : [] });
          } else if (plan.op === 'refused') {
            refused.push(file.name);
          } else if (plan.op === 'none') {
            present.push(file.name);
          }
        }
        store.documentsResource.reload();
        const skipped = uploadSkipMessage(refused, present, {
          refusedOne: store.i18n.upload_skip_refused_one(), refusedMany: store.i18n.upload_skip_refused_many(),
          existsOne: store.i18n.upload_skip_exists_one(), existsMany: store.i18n.upload_skip_exists_many(),
        });
        if (skipped) await showToast(store.toastController, skipped);
      },

      /**
       * Link documents picked from the storage (document browser) into the current folder: they only
       * gain the folder key, nothing is uploaded or created a second time. The narrow
       * `updateFolderMembership` write is the one the member rules admit, as in addFiles.
       */
      async linkDocuments(documents: DocumentModel[]): Promise<void> {
        const folderKey = store.listId().startsWith('f:') ? store.listId().substring(2) : '';
        if (!documents.length || !folderKey || !store.currentUser()) return;
        const plan = planDocumentLinks(documents, folderKey, store.tenantId());
        // each document is tried on its own: one denied write must not skip the rest or the reload
        let failed = 0;
        try {
          for (const { document, patch } of plan.links) {
            try {
              await store.documentService.updateFolderMembership(document, patch);
            } catch (ex) {
              failed++;
              console.error(`DocumentStore.linkDocuments: could not add ${document.okey} to folder ${folderKey}`, ex);
            }
          }
        } finally {
          store.documentsResource.reload();
        }
        if (failed > 0) await showToast(store.toastController, store.i18n.update_error());
        const skipped = uploadSkipMessage(plan.refused, plan.present, {
          refusedOne: store.i18n.upload_skip_refused_one(), refusedMany: store.i18n.upload_skip_refused_many(),
          existsOne: store.i18n.upload_skip_exists_one(), existsMany: store.i18n.upload_skip_exists_many(),
        });
        if (skipped) await showToast(store.toastController, skipped);
      },

      /**
       * Move a document into a folder (drag & drop): drop the folder the list is currently
       * filtered on and add the target. Documents outside a folder are simply added to it.
       */
      /**
       * Add the document to ANOTHER folder without taking it out of the current one.
       * `folderKeys` is many-to-many by design, but moveToFolder() below is a move — it drops the
       * source key — and drag-and-drop was the only way to change membership. That made the one
       * thing the model is built for impossible from the UI: curating a published subset (a
       * `*-public` folder the gallery endpoint serves) out of a larger internal folder, without
       * duplicating the file or removing it from where it belongs.
       */
      async addToFolder(document: DocumentModel, folderKey: string, readOnly = true): Promise<void> {
        if (readOnly || !folderKey) return;
        const keys = new Set(document.folderKeys ?? []);
        if (keys.has(folderKey)) return;
        keys.add(folderKey);
        await store.documentService.update({ ...document, folderKeys: [...keys] }, store.currentUser());
        store.documentsResource.reload();
      },

      /**
       * Ask which folder to add the document to, then add it. Every folder of the tenant is
       * offered except the ones it is already in — including folders outside the current subtree,
       * which is the point: the published folder normally lives in its own tree.
       */
      async promptAddToFolder(document: DocumentModel, readOnly = true): Promise<void> {
        if (readOnly) return;
        const current = new Set(document.folderKeys ?? []);
        const folders = (await firstValueFrom(store.folderService.list()))
          .filter((folder) => !current.has(folder.okey) && !folder.isArchived);

        if (folders.length === 0) {
          const info = await store.alertController.create({
            header: store.i18n.folder_add_title(),
            message: store.i18n.folder_add_none(),
            buttons: [store.i18n.cancel()]
          });
          await info.present();
          return;
        }

        const alert = await store.alertController.create({
          header: store.i18n.folder_add_title(),
          inputs: folders.map((folder) => ({
            type: 'radio' as const,
            label: folder.title || folder.name,
            value: folder.okey
          })),
          buttons: [
            { text: store.i18n.cancel(), role: 'cancel' },
            { text: store.i18n.folder_add_confirm(), role: 'confirm' }
          ]
        });
        await alert.present();
        const { data, role } = await alert.onDidDismiss();
        if (role !== 'confirm' || !data) return;
        // a radio group hands back the value itself, not a {values} map
        const folderKey: string = typeof data === 'string' ? data : (data.values ?? '');
        await this.addToFolder(document, folderKey, readOnly);
      },

      async moveToFolder(document: DocumentModel, folderKey: string): Promise<void> {
        const keys = new Set(document.folderKeys ?? []);
        if (keys.has(folderKey)) return;
        const from = store.listId().startsWith('f:') ? store.listId().substring(2) : undefined;
        if (from) keys.delete(from);
        keys.add(folderKey);
        await store.documentService.update({ ...document, folderKeys: [...keys] }, store.currentUser());
        store.documentsResource.reload();
      },

      /**
       * Create a folder below the current one, through the same FolderEditModal that edits one.
       * It replaced a bare name-prompt alert because publication needs more than a name: an
       * Ionic alert cannot mix a text input with a checkbox, and the folder form already exists.
       *
       * The KEY is the reason this is not a plain create. A published folder must end in
       * `-public` (see isFolderPublished / the gallery Cloud Function) and Firestore keys are
       * immutable, so the decision can only be made here, once. Unpublished folders keep the
       * random key createModel() generates — deriving keys for all of them would make two
       * same-named folders a silent overwrite, since createModel() writes with setDoc().
       */
      /**
       * «Neuen Ordner erstellen» (spec 1.189): asks for a name and creates the folder in the folder on screen
       * (at the root: a top-level folder), owned by the creator. The list stays where it is, the new folder
       * appears among the sub-folders. Inside a member-upload folder the new one inherits that
       * (`inheritMembersMayUpload`); everything else — description, tags, publishing — is «Ordner ändern».
       */
      async addFolder(): Promise<void> {
        const currentUser = store.currentUser();
        if (!currentUser) return;
        const parentFolderKey = store.listId().startsWith('f:') ? store.listId().substring(2) : '';
        const name = (await okrPrompt(store.alertController, store.i18n.folder_create_title(), store.i18n.folder_create_placeholder(),
          store.i18n.folder_create_ok(), store.i18n.cancel(), '', 'text'))?.trim();
        if (!name) return;
        const folder = newFolderModel(store.tenantId(), name.slice(0, NAME_LENGTH), parentFolderKey ? [parentFolderKey] : [], currentUser.personKey,
          parentFolderKey ? inheritMembersMayUpload(store.currentFolder()) : false);
        await store.folderService.create(folder, currentUser);
        store.subfoldersResource.reload();
        store.allFoldersResource.reload();
      },

      /** Open the FolderEditModal for the given folder (rename, membersMayUpload toggle). */
      async editFolder(folder?: FolderModel): Promise<void> {
        if (!folder) return;
        const { FolderEditModal } = await import('@okr/content-folder-feature');
        const modal = await store.modalController.create({
          component: FolderEditModal,
          componentProps: { folder, currentUser: store.currentUser(), readOnly: false }
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<FolderModel>();
        if (role === 'confirm' && data) {
          const currentUser = store.currentUser();
          // Same server-side detour as deleteFolder — firestore.rules' allow-update branch
          // on folders is the same content-manager-or-owner check as its allow-delete one.
          if (canWriteFolderDirectly(data, currentUser) || store.groupKey() === '') {
            await store.folderService.update(data, currentUser);
          } else {
            await store.folderService.updateAsGroupAdmin(data, store.groupKey(), currentUser);
          }
          store.subfoldersResource.reload();
          store.currentFolderResource.reload();
        }
      },

      /** Delete a folder after confirmation — only when it holds no documents and no subfolders. */
      async deleteFolder(folder?: FolderModel): Promise<void> {
        if (!folder) return;
        const docCount = store.folderDocumentCounts().get(folder.okey) ?? 0;
        const children = await firstValueFrom(store.folderService.listByParent(folder.okey));
        if (docCount > 0 || children.length > 0) {
          const alert = await store.alertController.create({ message: store.i18n.folder_not_empty(), buttons: ['OK'] });
          await alert.present();
          return;
        }
        const result = await confirm(store.alertController, store.i18n.folder_delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (result === true) {
          const currentUser = store.currentUser();
          // A group admin who neither manages content nor owns the folder is rejected by
          // firestore.rules (it cannot see group admin-ship) — route them through the
          // server instead of letting the write fail with permission-denied.
          if (canWriteFolderDirectly(folder, currentUser) || store.groupKey() === '') {
            await store.folderService.delete(folder, currentUser);
          } else {
            await store.folderService.deleteAsGroupAdmin(folder, store.groupKey(), currentUser);
          }
          store.subfoldersResource.reload();
        }
      },

      // add a new version of the document
      async update(document: DocumentModel, readOnly = true): Promise<void> {
        if (!document || readOnly) return;
        await this.add(document);
        //store.documentsResource.reload();
      },

      /** All versions of the given document, newest first — starting from any version of the chain. */
      getRevisions(document: DocumentModel): DocumentModel[] {
        return documentVersions(document, store.documents());
      },

      async export(type: string): Promise<void> {
        console.log(`DocumentStore.export(${type}) is not yet implemented (tbd)`);
      },

      async edit(document?: DocumentModel, readOnly = true): Promise<void> {
        if (!document) return;
        const { DocumentEditModal } = await import('./document-edit.modal');
        const modal = await store.modalController.create({
          component: DocumentEditModal,
          componentProps: {
            document,
            currentUser: store.currentUser(),
            tagModel: DocumentModelName,
            types: store.appStore.getCategory('document_type'),
            sources: store.appStore.getCategory('document_source'),
            readOnly
          }
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<DocumentModel>();
        if (role === 'confirm' && data && !readOnly) {
          await store.documentService.update(data, store.currentUser());
        }
        store.documentsResource.reload();
      },

      async delete(document?: DocumentModel, readOnly = true): Promise<void> {
        if (!document || readOnly) return;
        const result = await confirm(store.alertController, store.i18n.delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (result === true) {
          const currentUser = store.currentUser();
          // Same server-side detour as deleteFolder: a group admin who is neither admin,
          // author, nor owner of the document's folder cannot delete it from the client.
          if (canDeleteDocumentDirectly(document, store.currentFolder(), currentUser) || store.groupKey() === '') {
            await store.documentService.delete(document, currentUser);
          } else {
            await store.documentService.deleteAsGroupAdmin(document, store.groupKey());
          }
          // Reload only the documents (the realtime stream drops the deleted doc). Do NOT
          // reset() — that wiped listId/filters, which then showed ALL documents (folder
          // navigation lost) instead of the current folder's remaining documents.
          store.documentsResource.reload();
        }
      },

      async save(doc?: DocumentModel): Promise<void> {
        if (!doc) return;
        await (!doc.okey ? 
          store.documentService.create(doc, store.currentUser()) : 
          store.documentService.update(doc, store.currentUser()));
        store.appNavigationService.back();
      },

      /**
       * Open a document from its offline copy when the folder is available offline: PDF and
       * images in the in-app viewer (PDF on Android goes to the share sheet, its WebView cannot
       * render PDFs inline), anything else in the share sheet. Returns true when handled here.
       * Offline without a copy shows a toast. Otherwise the caller falls back to the online path.
       */
      async openOffline(document: DocumentModel): Promise<boolean> {
        if (!store.offlineFolders.enabled()) return false;
        const entry = store.offlineFolders.entry(document.okey);
        if (!entry) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            await showToast(store.toastController, store.i18n.offline_notStored());
            return true;
          }
          return false;
        }
        const uri = await store.offlineFolders.localUri(document.okey);
        if (!uri) return false;
        const ext = (entry.file.split('.').pop() ?? '').toLowerCase();
        const kind = ext === 'pdf' ? 'pdf' : ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'svg'].includes(ext) ? 'image' : undefined;
        if (kind && !(kind === 'pdf' && Capacitor.getPlatform() === 'android')) {
          const { OfflineDocumentViewerModal } = await import('./offline-document-viewer.modal');
          const modal = await store.modalController.create({
            component: OfflineDocumentViewerModal,
            componentProps: { title: document.title || fileName(document.fullPath), src: Capacitor.convertFileSrc(uri), kind },
            cssClass: 'modal-fullscreen'
          });
          await modal.present();
          return true;
        }
        const { Share } = await import('@capacitor/share');
        try {
          await Share.share({ files: [uri] });
        } catch (e) {
          // closing the share sheet rejects with «Share canceled»: the normal way to leave it
          if (!/cancel/i.test(e instanceof Error ? e.message : String(e))) console.warn('offline share failed', e);
        }
        return true;
      },

      async openDocument(document: DocumentModel): Promise<void> {
        if (await this.openOffline(document)) return;
        await Browser.open({ url: document.url, windowName: '_blank' });
      },

      async preview(document?: DocumentModel, readOnly = true): Promise<void> {
        if (!document || readOnly) return;
        await this.openDocument(document);
      },

      /** Show the file in a new tab. Only for a direct tap: after an ActionSheet the browser blocks the tab, use download(). */
      async openInTab(document: DocumentModel): Promise<void> {
        if (await this.openOffline(document)) return;
        // null = the tab was blocked: save the file instead of doing nothing
        if (!window.open(document.url, '_blank')) await this.saveToDevice(document);
      },

      async download(document?: DocumentModel, readOnly = true): Promise<void> {
        if (!document || readOnly) return;
        if (await this.openOffline(document)) return;
        await this.saveToDevice(document);
      },

      /**
       * Fetch the file and save it under its own name. Never `window.open` here: after the await on an
       * ActionSheet the user gesture has expired and Safari blocks the tab without a word.
       * Native and iOS web go through downloadFile() (share sheet), where saving a blob is unreliable.
       */
      async saveToDevice(document: DocumentModel): Promise<void> {
        const name = fileName(document.fullPath) || document.title || 'document';
        try {
          if (Capacitor.isNativePlatform() || isPlatform('ios')) await downloadFile(document.url, name);
          else await saveFile(document.url, name);
        } catch (ex) {
          // closing the native share sheet rejects with «Share canceled»: the normal way to leave it
          if (/cancel/i.test(ex instanceof Error ? ex.message : String(ex))) return;
          console.error(`DocumentStore.saveToDevice: could not download ${document.okey}`, ex);
          await showToast(store.toastController, '@shared/ui.download.openFailed');
        }
      },

      /**
       * Share an internal document via the platform share sheet (native + mobile web)
       * or save it (desktop). Fetches the Firebase Storage download URL into a blob and
       * hands it to the platform-aware downloadFile() helper. Unlike download(), this is
       * available to read-only users too — sharing is a read operation.
       */
      async share(document?: DocumentModel): Promise<void> {
        if (!document?.url) return;
        const name = fileName(document.fullPath) || document.title || 'document';
        await downloadFile(document.url, name);
      },

      /**
       * Open the vectorize modal (raster → SVG). The CF persists the rendering itself, so there is
       * nothing to save here; the document stream picks up the new `renderings[]` entry.
       */
      async vectorize(document: DocumentModel, readOnly = true): Promise<void> {
        if (readOnly) return;
        const { VectorizeModal } = await import('./vectorize.modal');
        const modal = await store.modalController.create({
          component: VectorizeModal,
          componentProps: { document }
        });
        await modal.present();
        await modal.onWillDismiss();
      },

      async showRevisions(document: DocumentModel): Promise<void> {
        const revisions = this.getRevisions(document);
        const { DocumentRevisionsModal } = await import('./document-revisions.modal');
        const modal = await store.modalController.create({
          component: DocumentRevisionsModal,
          componentProps: { revisions }
        });
        await modal.present();
        await modal.onWillDismiss();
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

      async openPriorVersion(key: string, tags:string, types: CategoryListModel, sources: CategoryListModel): Promise<void> {
        const prior = await firstValueFrom(store.documentService.read(key));
        if (!prior) return;
        const modal = await store.modalController.create({
          component: DocumentEditModal,
          componentProps: {
            document: prior,
            currentUser: store.currentUser(),
            tags,
            types,
            sources,
            readOnly: true
          }
        });
        await modal.present();
        await modal.onWillDismiss();
      }
    };
  }),
);
