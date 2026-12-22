import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { FirebaseStorage, getDownloadURL, ref } from 'firebase/storage';
import { of } from 'rxjs';

import { STORAGE } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DocumentCollection, DocumentModel, DrawingModel, UserModel } from '@okr/shared-models';
import { AlertService, AppNavigationService, downloadFile, navigateByUrl } from '@okr/shared-util-angular';
import { chipMatches, nameMatches } from '@okr/shared-util-core';

import { DRAWINGS_FOLDER_MISSING, DrawingFileService, DrawingService } from '@okr/instruments-vectordraw-data-access';
import { DRAWING_UI_I18N_KEYS, DrawingUiI18n } from '@okr/instruments-vectordraw-ui';
import {
  canEditDrawing, canViewDrawing, createEmptyDrawingDocument, DRAWING_I18N_KEYS, DrawingDocument, drawingPayload, DrawingI18n,
  isVersionDue, shouldOfferDraft, shouldWriteVersion,
} from '@okr/instruments-vectordraw-util';

import { DrawingDraftService } from './drawing-draft.service';
import { DRAWING_FEATURE_I18N_KEYS, DrawingFeatureI18n } from './drawing-feature-i18n';

/** What the store needs from the editor's `DrawingCanvas` (attached by `DrawingEditorPage`). */
export interface DrawingCanvasPort {
  flush(): DrawingDocument | undefined;
  getDocument(): DrawingDocument;
  exportSvg(): string;
  exportPng(scale?: number): Promise<Blob>;
  markSaved(): void;
}

interface VersionSnapshot {
  drawing: DrawingModel;
  currentUser: UserModel;
  canvas: DrawingCanvasPort;
  doc: DrawingDocument;
  svg: string;
  png: Promise<Blob>;
}

/** Scale of the PNG thumbnail written with every version (lists, chat, mail, public view). */
const THUMBNAIL_SCALE = 0.5;

export type DrawingState = {
  listId: string;                        // '' = no list (editor only): the list query is not run
  searchTerm: string;
  selectedTag: string;
  drawingKey: string;                    // the drawing open in the editor
  current: DrawingDocument | undefined;  // the content the editor shows
  currentVersion: DocumentModel | undefined;
  savedPayload: string | undefined;      // drawingPayload of the last written (or loaded) version
  unsavedSince: number | undefined;      // epoch ms of the first change after that version
  loadedKey: string;                     // the drawing whose content is loaded ('' = none yet)
  loadError: boolean;
  saving: boolean;
  versions: DocumentModel[];
};

export const initialState: DrawingState = {
  listId: '',
  searchTerm: '',
  selectedTag: '',
  drawingKey: '',
  current: undefined,
  currentVersion: undefined,
  savedPayload: undefined,
  unsavedSince: undefined,
  loadedKey: '',
  loadError: false,
  saving: false,
  versions: [],
};

/**
 * Drawings (spec 1.239): the list, the editor session (content, versions, local draft) and the dialogs.
 * Provided by `DrawingList` and `DrawingEditorPage`, one instance each.
 */
export const DrawingStore = signalStore(
  withState(initialState),
  withProps(() => ({
    drawingService: inject(DrawingService),
    drawingFileService: inject(DrawingFileService),
    draftService: inject(DrawingDraftService),
    firestoreService: inject(FirestoreService),
    storage: inject(STORAGE) as FirebaseStorage,
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    i18nService: inject(I18nService),
    router: inject(Router),
    appNavigationService: inject(AppNavigationService),
    /** the editor's canvas and the save queue — not state: never rendered, never compared */
    session: { canvas: undefined as DrawingCanvasPort | undefined, queue: Promise.resolve(true) },
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(DRAWING_FEATURE_I18N_KEYS) as DrawingFeatureI18n,
    formI18n: store.i18nService.translateAll(DRAWING_I18N_KEYS) as DrawingI18n,
    uiI18n: store.i18nService.translateAll(DRAWING_UI_I18N_KEYS) as DrawingUiI18n,
    fileI18n: store.i18nService.translateAll({ folderMissing: DRAWINGS_FOLDER_MISSING }),
  })),
  withProps((store) => ({
    drawingsResource: rxResource({
      params: () => store.listId() ? { listId: store.listId(), currentUser: store.appStore.currentUser() } : undefined,
      stream: ({ params }) => params ? store.drawingService.list() : of([] as DrawingModel[]),
    }),
    drawingResource: rxResource({
      params: () => store.drawingKey() ? { key: store.drawingKey() } : undefined,
      stream: ({ params }) => params ? store.drawingService.read(params.key) : of(undefined),
    }),
  })),

  withComputed((store) => ({
    currentUser: computed(() => store.appStore.currentUser()),
    tenantId: computed(() => store.appStore.tenantId()),
    imgixBaseUrl: computed(() => store.appStore.env.services.imgixBaseUrl),
    /** the drawings the user may see (roleNeeded hides, it does not protect — owner decision) */
    drawings: computed(() => (store.drawingsResource.value() ?? []).filter((d) => canViewDrawing(d, store.appStore.currentUser()))),
    drawing: computed(() => store.drawingResource.value()),
    isLoading: computed(() => store.drawingsResource.isLoading()),
    isDrawingLoading: computed(() => store.drawingResource.isLoading()),
  })),
  withComputed((store) => ({
    drawingsCount: computed(() => store.drawings().length),
    filteredDrawings: computed(() => store.drawings().filter((d) =>
      nameMatches(d.index, store.searchTerm()) && chipMatches(d.tags, store.selectedTag()))),
    canView: computed(() => canViewDrawing(store.drawing(), store.currentUser())),
    canEdit: computed(() => canEditDrawing(store.drawing(), store.currentUser())),
    isDirty: computed(() => store.unsavedSince() !== undefined),
    /** the SVG rendition of the current version, for the read-only view */
    svgUrl: computed(() => {
      const svg = store.currentVersion()?.renderings?.find((r) => r.format === 'svg');
      return svg ? `${store.imgixBaseUrl()}/${svg.fullPath}` : '';
    }),
  })),

  withMethods((store) => {
    /** A fetchable URL of a stored file (the rules check the caller's tenant). */
    async function storageUrl(fullPath: string): Promise<string> {
      return await getDownloadURL(ref(store.storage, fullPath));
    }

    async function rendition(version: DocumentModel | undefined, format: 'svg' | 'png'): Promise<Response> {
      const fullPath = version?.renderings?.find((r) => r.format === format)?.fullPath;
      if (!fullPath) throw new Error(`DrawingStore: version ${version?.okey} has no ${format} rendition.`);
      const response = await fetch(await storageUrl(fullPath));
      if (!response.ok) throw new Error(`DrawingStore: ${format} of ${version?.okey}: HTTP ${response.status}`);
      return response;
    }

    function personKey(): string {
      return store.currentUser()?.personKey ?? '';
    }

    async function saveDraft(doc: DrawingDocument): Promise<void> {
      const drawing = store.drawing();
      if (!drawing || !personKey()) return;
      await store.draftService.save({
        drawingKey: drawing.okey,
        userKey: personKey(),
        savedAt: new Date().toISOString(),
        baseDocumentKey: drawing.documentKey ?? '',
        content: doc,
      });
    }

    async function clearDraft(drawingKey: string): Promise<void> {
      if (personKey()) await store.draftService.clear(drawingKey, personKey());
    }

    function errorMessage(ex: unknown, fallback: string): string {
      return ex instanceof Error && ex.message === DRAWINGS_FOLDER_MISSING ? store.fileI18n.folderMissing() : fallback;
    }

    /**
     * Takes what a version needs from the canvas NOW (synchronously, while the canvas still exists — the page may be
     * leaving): the flushed content, its SVG and the PNG export started. 'unchanged' when there is nothing new;
     * undefined when nothing can be taken (no canvas, no rights, a document still loading).
     */
    function takeSnapshot(): VersionSnapshot | 'unchanged' | undefined {
      const canvas = store.session.canvas;
      const drawing = store.drawing();
      const currentUser = store.currentUser();
      if (!canvas || !drawing || !currentUser || !canEditDrawing(drawing, currentUser)) return undefined;
      const doc = canvas.flush();   // undefined while a document loads: then never write
      if (!doc) return undefined;
      if (!shouldWriteVersion(doc, store.savedPayload())) return 'unchanged';
      try {
        const png = canvas.exportPng(THUMBNAIL_SCALE);
        png.catch(() => undefined);   // awaited in writeVersion; never an unhandled rejection
        return { drawing, currentUser, canvas, doc, svg: canvas.exportSvg(), png };
      } catch (ex) {
        console.error('DrawingStore.save: export failed:', ex);
        return undefined;
      }
    }

    /** Writes one snapshot as a version. Resolves false when nothing could be written (the draft keeps the edits). */
    async function writeVersion(snapshot: VersionSnapshot | 'unchanged' | undefined): Promise<boolean> {
      if (snapshot === 'unchanged') return true;
      if (!snapshot) return false;
      const { drawing, currentUser } = snapshot;
      // a save queued before this one may have written the same content already
      if (!shouldWriteVersion(snapshot.doc, store.savedPayload())) return true;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return false;

      const payload = drawingPayload(snapshot.doc);
      patchState(store, { saving: true });
      try {
        const png = await snapshot.png;
        const key = await store.drawingFileService.saveVersion(drawing, snapshot.doc, snapshot.svg, png, currentUser);
        const pending = drawingPayload(store.current() ?? snapshot.doc) !== payload;   // edits made while saving
        patchState(store, {
          savedPayload: payload,
          unsavedSince: pending ? Date.now() : undefined,
          currentVersion: await store.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, key) ?? store.currentVersion(),
        });
        if (!pending) {
          try { if (drawingPayload(snapshot.canvas.getDocument()) === payload) snapshot.canvas.markSaved(); } catch { /* canvas gone */ }
          await clearDraft(drawing.okey);
        }
        if (store.versions().length > 0) patchState(store, { versions: await store.drawingFileService.listVersions({ ...drawing, documentKey: key }) });
        return true;
      } catch (ex) {
        console.error('DrawingStore.save: version not written:', ex);
        await store.alertService.showToast(errorMessage(ex, store.i18n.editor_saveError()));
        return false;
      } finally {
        patchState(store, { saving: false });
      }
    }

    return {
      /******************************** list ******************************************* */
      setListId(listId: string): void {
        patchState(store, { listId: listId || 'all' });
      },
      setSearchTerm(searchTerm: string): void {
        patchState(store, { searchTerm });
      },
      setSelectedTag(selectedTag: string): void {
        patchState(store, { selectedTag });
      },
      getTags(): string {
        return store.appStore.getTags('drawing');
      },
      /** whether the current user may change this drawing (its editRoleNeeded) */
      mayEdit(drawing: DrawingModel): boolean {
        return canEditDrawing(drawing, store.currentUser());
      },

      /** Opens the editor page, so that its back button returns here. */
      async open(drawing: DrawingModel): Promise<void> {
        const url = `/drawing/${drawing.okey}`;
        store.appNavigationService.resetLinkHistory(store.router.url);
        store.appNavigationService.pushLink(url);
        await navigateByUrl(store.router, url);
      },

      /** Asks for name, size and rights of a new drawing, creates it and opens it in the editor. */
      async add(): Promise<void> {
        const created = await this.edit(new DrawingModel(store.tenantId()));
        if (created) await this.open(created);
      },

      /**
       * Name, size and rights of a drawing (read-only without its editRoleNeeded).
       * @returns the saved drawing, or undefined when nothing was saved
       */
      async edit(drawing: DrawingModel): Promise<DrawingModel | undefined> {
        const isNew = !drawing.okey;
        const readOnly = !isNew && !canEditDrawing(drawing, store.currentUser());
        // dynamic import: the modal is only loaded when it opens
        const { DrawingEditModal } = await import('./drawing-edit.modal');
        const modal = await store.modalController.create({
          component: DrawingEditModal,
          componentProps: {
            drawing,
            roles: store.appStore.getCategory('roles'),
            readOnly,
            sizeReadOnly: !!drawing.documentKey,
          },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<DrawingModel>();
        if (role !== 'confirm' || !data || readOnly) return undefined;
        const key = isNew
          ? await store.drawingService.create(data, store.currentUser())
          : await store.drawingService.update(data, store.currentUser());
        store.drawingsResource.reload();
        return key ? { ...data, okey: key } : undefined;
      },

      async archive(drawing: DrawingModel): Promise<void> {
        if (!canEditDrawing(drawing, store.currentUser())) return;
        if (!await store.alertService.confirm(store.i18n.archive_confirm(), true)) return;
        await store.drawingService.archive(drawing, store.currentUser());
        store.drawingsResource.reload();
      },

      /** Downloads the SVG of the current version (the bearbeitbare Datei: it re-imports editable). */
      async exportSvg(drawing: DrawingModel): Promise<void> {
        if (!drawing.documentKey) {
          await store.alertService.showToast(store.i18n.export_noVersion());
          return;
        }
        try {
          const version = await store.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, drawing.documentKey);
          const fullPath = version?.renderings?.find((r) => r.format === 'svg')?.fullPath;
          if (!fullPath) throw new Error(`DrawingStore.exportSvg: version ${drawing.documentKey} has no svg.`);
          await downloadFile(await storageUrl(fullPath), `${drawing.name || 'drawing'}.svg`);
        } catch (ex) {
          console.error(ex);
          await store.alertService.showToast(store.i18n.export_error());
        }
      },

      /******************************** editor ******************************************* */
      setDrawingKey(drawingKey: string): void {
        if (drawingKey === store.drawingKey()) return;
        patchState(store, { ...initialState, listId: store.listId(), drawingKey });
      },

      attachCanvas(canvas: DrawingCanvasPort | undefined): void {
        store.session.canvas = canvas;
      },

      /**
       * Loads the current version of the open drawing (once per drawing) and offers a newer local draft.
       * A failed load leaves `current` empty, so no canvas opens that could overwrite the drawing.
       */
      async loadCurrent(): Promise<void> {
        const drawing = store.drawing();
        if (!drawing || store.loadedKey() === drawing.okey) return;
        patchState(store, { loadedKey: drawing.okey, loadError: false });
        let content: DrawingDocument;
        let currentVersion: DocumentModel | undefined;
        try {
          if (drawing.documentKey) {
            currentVersion = await store.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, drawing.documentKey);
            content = await store.drawingFileService.loadVersion(drawing.documentKey);
          } else {
            content = createEmptyDrawingDocument(drawing.width ?? 1600, drawing.height ?? 900);
          }
        } catch (ex) {
          console.error(`DrawingStore.loadCurrent(${drawing.okey}):`, ex);
          patchState(store, { loadError: true, currentVersion });
          return;
        }
        const payload = drawingPayload(content);
        patchState(store, { current: content, currentVersion, savedPayload: payload, unsavedSince: undefined });

        if (!personKey() || !canEditDrawing(drawing, store.currentUser())) return;
        const draft = await store.draftService.load(drawing.okey, personKey());
        if (!draft) return;
        if (shouldOfferDraft(draft, drawing, payload) && await store.alertService.confirm(store.i18n.editor_draftRestore(), true)) {
          patchState(store, { current: draft.content, unsavedSince: Date.now() });
        } else {
          await clearDraft(drawing.okey);
        }
      },

      /** A (debounced) change from the canvas: keep it, autosave the draft, write a version when due. */
      async onDrawingChange(doc: DrawingDocument): Promise<void> {
        const changed = drawingPayload(doc) !== store.savedPayload();
        patchState(store, { current: doc, unsavedSince: changed ? (store.unsavedSince() ?? Date.now()) : undefined });
        if (!changed) return;
        await saveDraft(doc);
        await this.saveIfDue();
      },

      /** Writes a version after 5 minutes of active editing. */
      async saveIfDue(): Promise<void> {
        if (isVersionDue(store.unsavedSince(), Date.now())) await this.save();
      },

      /**
       * Writes the canvas content as a new version when it changed (on leave, periodically, before a restore).
       * Saves run one after another. Resolves false when the content could not be written (the draft keeps it).
       */
      save(): Promise<boolean> {
        const snapshot = takeSnapshot();
        const next = store.session.queue.then(() => writeVersion(snapshot), () => writeVersion(snapshot));
        store.session.queue = next;
        return next;
      },

      async loadVersions(): Promise<void> {
        const drawing = store.drawing();
        if (!drawing) return;
        try {
          patchState(store, { versions: await store.drawingFileService.listVersions(drawing) });
        } catch (ex) {
          console.error('DrawingStore.loadVersions:', ex);
        }
      },

      /**
       * «Diese Version wiederherstellen»: writes the content of an older version as the new current version
       * (the chain is never rewritten; the cleanup keeps versions that were restored from).
       */
      async restore(documentKey: string): Promise<void> {
        const drawing = store.drawing();
        const currentUser = store.currentUser();
        if (!drawing || !currentUser || !canEditDrawing(drawing, currentUser)) return;
        if (!await store.alertService.confirm(store.i18n.editor_restoreConfirm(), true)) return;
        await this.save();   // pending edits become a version first, so they are not lost
        try {
          const version = await store.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, documentKey);
          const content = await store.drawingFileService.loadVersion(documentKey);
          const svg = await (await rendition(version, 'svg')).text();
          const png = await (await rendition(version, 'png')).blob();
          const latest = store.drawing() ?? drawing;
          const key = await store.drawingFileService.saveVersion(latest, content, svg, png, currentUser, { restoredFrom: documentKey });
          patchState(store, {
            current: content,
            savedPayload: drawingPayload(content),
            unsavedSince: undefined,
            currentVersion: await store.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, key),
          });
          await clearDraft(drawing.okey);
          patchState(store, { versions: await store.drawingFileService.listVersions({ ...latest, documentKey: key }) });
          await store.alertService.showToast(store.i18n.editor_restoreConf());
        } catch (ex) {
          console.error(`DrawingStore.restore(${documentKey}):`, ex);
          await store.alertService.showToast(errorMessage(ex, store.i18n.editor_restoreError()));
        }
      },
    };
  }),
);
