import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import type { FirebaseStorage } from 'firebase/storage';
import { of } from 'rxjs';

import { OfflineFolderService } from '@okr/content-document-data-access';
import { FILE_SOURCE_PICKER, STORAGE } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DocumentCollection, DocumentModel, DrawingCollection, DrawingModel, effectiveEditRole, UserModel } from '@okr/shared-models';
import { AlertService, AppNavigationService, downloadFile, navigateByUrl } from '@okr/shared-util-angular';
import { chipMatches, fill, nameMatches } from '@okr/shared-util-core';

import {
  DRAWING_DOCUMENT_TYPE, DRAWING_IMAGES_TOO_LARGE, DRAWING_STALE_BASE, DRAWINGS_FOLDER_MISSING, DrawingFileService, DrawingService, drawingVersionPathPrefix, SaveVersionOptions,
} from '@okr/instruments-vectordraw-data-access';
import { DRAWING_UI_I18N_KEYS, DrawingUiI18n } from '@okr/instruments-vectordraw-ui';
import {
  canEditDrawing, canViewDrawing, classifyImport, drawingSvgPath, isConnectivityFailure, isOwnVersionCopy, reconnectStep, createEmptyDrawingDocument, DRAWING_FILE_MIMETYPE, DRAWING_I18N_KEYS,
  DRAWING_IMPORT_MIMETYPES, DrawingDocument, DrawingExportFormat, drawingFileName, drawingPayload, DrawingI18n, drawingRoleOptions,
  DroppedFeature, droppedFeatures, importTooLarge, isVersionDue, MAX_IMPORT_BYTES, migrateDrawingDocument, RASTER_IMPORT_MIMETYPES,
  readMetadataFromSvg, sanitizeDrawingDocument, sanitizeSvgForImport, draftOffer, shouldWriteVersion, stripDataUrls,
  SVG_DROPPED_INVALID, toSvgWithMetadata,
} from '@okr/instruments-vectordraw-util';

import { DrawingDraftService } from './drawing-draft.service';
import { DrawingImportHandoff } from './drawing-import-handoff.service';
import { DRAWING_FEATURE_I18N_KEYS, DrawingFeatureI18n } from './drawing-feature-i18n';

/** What the store needs from the editor's `DrawingCanvas` (attached by `DrawingEditorPage`). */
export interface DrawingCanvasPort {
  flush(): DrawingDocument | undefined;
  loadDocument(doc: DrawingDocument): Promise<boolean>;
  getDocument(): DrawingDocument;
  exportSvg(): string;
  exportPng(scale?: number): Promise<Blob>;
  markSaved(): void;
  importSvg(svg: string): Promise<string[]>;
  addImage(url: string): Promise<void>;
}

interface VersionSnapshot {
  drawing: DrawingModel;
  currentUser: UserModel;
  canvas: DrawingCanvasPort;
  doc: DrawingDocument;
  svg: string;
  png: Promise<Blob>;
  /** the load the content belongs to (`session.epoch`): a snapshot of an earlier load is never written */
  epoch: number;
}

/** Scale of the PNG thumbnail written with every version (lists, chat, mail, public view). */
const THUMBNAIL_SCALE = 0.5;
/** Scale of the PNG download (spec 1.239 §9.2). */
const EXPORT_PNG_SCALE = 2;
const MB = 1024 * 1024;

/** Shown to the user when an import fails; its message is already a sentence for the toast. */
class ImportProblem extends Error {}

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
  /** the version key whose content came from the offline copy ('' = from the server): read-only until reconciled */
  loadedFromCopy: string;
  /** the version the editor's content is based on ('' = none): a save writes only while the drawing points at it (R24) */
  baseKey: string;
  /** the editor reloads from the server (after a reconnect or a stale save): read-only, no save */
  reloading: boolean;
  saving: boolean;
  restoring: boolean;                    // a restore runs (confirm → pre-save → load → write)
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
  loadedFromCopy: '',
  baseKey: '',
  reloading: false,
  saving: false,
  restoring: false,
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
    storage: inject(STORAGE),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    i18nService: inject(I18nService),
    router: inject(Router),
    appNavigationService: inject(AppNavigationService),
    /** the one way to pick a file (images skill); optional: an app without it offers no import */
    filePicker: inject(FILE_SOURCE_PICKER, { optional: true }),
    importHandoff: inject(DrawingImportHandoff),
    /** the pinned offline folders (spec 1.237): native apps only */
    offlineFolders: Capacitor.isNativePlatform() ? inject(OfflineFolderService) : undefined,
    /** the editor's canvas, the save queue and its length — not state: never rendered, never compared */
    session: {
      canvas: undefined as DrawingCanvasPort | undefined, queue: Promise.resolve(true), pending: 0,
      /** counts the loads: a snapshot taken before the latest load is never written */
      epoch: 0,
      /** the running load, the running reconnect (one at a time), and whether another was asked for meanwhile */
      loading: undefined as Promise<void> | undefined,
      reconnecting: undefined as Promise<void> | undefined,
      reconnectAgain: false,
      /** a save found the drawing on another version (R24): the next reconnect reloads from the server */
      staleBase: false,
      /** the editor page is leaving: a late stale save keeps its draft only (no dialog, no reload) */
      leaving: false,
    },
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(DRAWING_FEATURE_I18N_KEYS) as DrawingFeatureI18n,
    formI18n: store.i18nService.translateAll(DRAWING_I18N_KEYS) as DrawingI18n,
    uiI18n: store.i18nService.translateAll(DRAWING_UI_I18N_KEYS) as DrawingUiI18n,
    fileI18n: store.i18nService.translateAll({
      folderMissing: DRAWINGS_FOLDER_MISSING, imagesTooLarge: DRAWING_IMAGES_TOO_LARGE, staleBase: DRAWING_STALE_BASE,
    }),
  })),
  withProps((store) => ({
    drawingsResource: rxResource({
      params: () => store.listId() ? { listId: store.listId(), currentUser: store.appStore.currentUser() } : undefined,
      stream: ({ params }) => params ? store.drawingService.list(params.currentUser) : of([] as DrawingModel[]),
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
    /** changes may be written: the content is neither an unreconciled offline copy nor being reloaded */
    writable: computed(() => !store.loadedFromCopy() && !store.reloading()),
    /** a version is being written or restored: no second restore */
    busy: computed(() => store.saving() || store.restoring()),
    /** origins a drawing may load images from (the app itself and imgix), as the canvas allows them */
    imageOrigins: computed(() => imageOriginsOf(store.appStore.env.services.imgixBaseUrl)),
    /** storage path of the current version's SVG, derived from the drawing alone: what the viewer's offline copy must match (S22) */
    svgPath: computed(() => {
      const drawing = store.drawing();
      return drawing?.documentKey && drawing.updatedAt ? drawingSvgPath(store.appStore.tenantId(), drawing.okey, drawing.updatedAt) : '';
    }),
    /**
     * The SVG rendition of the current version, for the read-only view: from the derived path (as `svgPath`), never
     * from a path recorded on the version document — the drawings folder is open to members (R14).
     */
    svgUrl: computed(() => {
      const drawing = store.drawing();
      if (!drawing?.documentKey || !drawing.updatedAt) return '';
      return `${store.imgixBaseUrl()}/${drawingSvgPath(store.tenantId(), drawing.okey, drawing.updatedAt)}`;
    }),
  })),

  withMethods((store) => {
    /** A fetchable URL of a stored file (the rules check the caller's tenant). */
    async function storageUrl(fullPath: string): Promise<string> {
      const { getDownloadURL, ref } = await import('firebase/storage');
      const storage = await store.storage();
      return await getDownloadURL(ref(storage, fullPath));
    }

    /**
     * A version from a folder pinned offline (spec 1.239 §12, native apps only): its stored document fields and its
     * native file. undefined when it is not stored, not readable, or not a version of this drawing (S24: the drawing
     * type and both recorded storage paths under this drawing's version prefix — the checks of `versionFile`).
     */
    async function loadOfflineCopy(drawing: DrawingModel, documentKey: string): Promise<{ content: DrawingDocument; version: DocumentModel } | undefined> {
      const offlineFolders = store.offlineFolders;
      if (!offlineFolders?.enabled()) return undefined;
      try {
        const entry = offlineFolders.entry(documentKey);
        if (!entry || entry.storedFormat !== 'svg') return undefined;
        const nativePath = entry.extraFiles?.find((e) => e.format === '')?.path;
        if (!isOwnVersionCopy({ type: entry.model.type, svgPath: entry.path, nativePath }, store.tenantId(), drawing.okey)) {
          console.warn(`DrawingStore: offline copy ${documentKey} is not a version of drawing ${drawing.okey}.`);
          return undefined;
        }
        const uri = await offlineFolders.localUri(documentKey, '');
        if (!uri) return undefined;
        const response = await fetch(Capacitor.convertFileSrc(uri));
        if (!response.ok) return undefined;
        return { content: migrateDrawingDocument(await response.json()), version: entry.model as DocumentModel };
      } catch (ex) {
        console.warn(`DrawingStore: offline copy of ${documentKey} not readable:`, ex);
        return undefined;
      }
    }

    /**
     * A file of a version of this drawing, by its Storage path — never by a URL stored on the record. The version
     * must be a drawing version and the path one of this drawing's version files (spec 1.239 R14): the drawings
     * folder is open to members, so a record could point anywhere.
     */
    async function versionFile(drawing: DrawingModel, documentKey: string, format: 'native' | 'svg'): Promise<Response> {
      const version = await store.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, documentKey);
      const prefix = drawingVersionPathPrefix(store.tenantId(), drawing.okey);
      if (!version || version.type !== DRAWING_DOCUMENT_TYPE || !(version.fullPath ?? '').startsWith(prefix)) {
        throw new Error(`DrawingStore: ${documentKey} is not a version of drawing ${drawing.okey}.`);
      }
      const fullPath = format === 'native' ? version.fullPath : version.renderings?.find((r) => r.format === 'svg')?.fullPath;
      if (!fullPath?.startsWith(prefix)) throw new Error(`DrawingStore: version ${documentKey} has no ${format} file of this drawing.`);
      const response = await fetch(await storageUrl(fullPath));
      if (!response.ok) throw new Error(`DrawingStore: ${format} of ${documentKey}: HTTP ${response.status}`);
      return response;
    }

    /** The stored SVG of a version, cleaned like an import: never hand out stored bytes as they are (S10). */
    async function cleanStoredSvg(drawing: DrawingModel, documentKey: string): Promise<string> {
      const raw = await (await versionFile(drawing, documentKey, 'svg')).text();
      const origins = store.imageOrigins();
      const { svg, dropped } = sanitizeSvgForImport(raw, origins);
      if (dropped.includes(SVG_DROPPED_INVALID)) throw new Error(`DrawingStore: svg of ${documentKey} is invalid.`);
      // read from raw: the sanitiser drops <metadata>; re-embedded via the DOM after sanitising (S11)
      const native = readMetadataFromSvg(raw);
      return native ? toSvgWithMetadata(svg, sanitizeDrawingDocument(native, origins).doc) : svg;
    }

    async function downloadBlob(blob: Blob, fileName: string): Promise<void> {
      const url = URL.createObjectURL(blob);
      try {
        await downloadFile(url, fileName);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    /** The current version's native document, read after the version check and sanitised like an import (S10). */
    async function cleanStoredDocument(drawing: DrawingModel, documentKey: string): Promise<DrawingDocument> {
      const raw = migrateDrawingDocument(await (await versionFile(drawing, documentKey, 'native')).json());
      return withoutMeta(sanitizeDrawingDocument(raw, store.imageOrigins()).doc);
    }

    function withoutMeta(doc: DrawingDocument): DrawingDocument {
      const rest = { ...doc };
      delete rest.meta;
      return rest;
    }

    /** The plain words for dropped content, e.g. «eingebauter Programmcode, Verweise auf andere Webseiten». */
    function featureNames(features: DroppedFeature[]): string {
      const names: Record<DroppedFeature, () => string> = {
        scripts: store.i18n.import_featureScripts,
        embedded: store.i18n.import_featureEmbedded,
        links: store.i18n.import_featureLinks,
        effects: store.i18n.import_featureEffects,
        images: store.i18n.import_featureImages,
        other: store.i18n.import_featureOther,
      };
      return features.map((f) => names[f]()).join(', ');
    }

    async function reportDropped(dropped: readonly string[]): Promise<void> {
      const features = droppedFeatures(dropped);
      if (features.length > 0) await store.alertService.showToast(fill(store.i18n.import_dropped(), { features: featureNames(features) }));
    }

    /** The open editor's canvas, drawing and user when the user may change the drawing; otherwise undefined. */
    function editorSession(): { canvas: DrawingCanvasPort; drawing: DrawingModel; currentUser: UserModel } | undefined {
      const canvas = store.session.canvas;
      const drawing = store.drawing();
      const currentUser = store.currentUser();
      if (!canvas || !drawing || !currentUser || !canEditDrawing(drawing, currentUser) || !canvas.flush()) return undefined;
      return { canvas, drawing, currentUser };
    }

    /**
     * Shows `doc` in the canvas (sanitised there) as an unsaved edit of the open drawing: the change is kept as a draft
     * and written as a new version like any other edit. Pictures embedded as `data:` are uploaded first.
     */
    async function showAsEdit(canvas: DrawingCanvasPort, doc: DrawingDocument, currentUser: UserModel): Promise<void> {
      const { content } = await store.drawingFileService.uploadDataUrls(doc, '', currentUser);
      if (!(await canvas.loadDocument(content))) throw new Error('DrawingStore: imported drawing could not be shown.');
      const shown = canvas.getDocument();
      const changed = drawingPayload(shown) !== store.savedPayload();
      patchState(store, { current: shown, unsavedSince: changed ? (store.unsavedSince() ?? Date.now()) : store.unsavedSince() });
      await saveDraft(shown);
    }

    /** An editable drawing (`.okrdraw.json` or the document inside an exported SVG) REPLACES the content, after asking. */
    async function importNative(raw: DrawingDocument): Promise<void> {
      const session = editorSession();
      if (!session) return;
      // an empty drawing (e.g. just created for this import) has nothing to replace: no question
      const isEmpty = session.canvas.getDocument().fabric.objects.length === 0;
      if (!isEmpty && !await store.alertService.confirm(store.i18n.import_replaceConfirm(), true)) return;
      // the content shown now becomes a version first — when that fails nothing is replaced
      if (!(await enqueue(takeSnapshot()))) return;
      // sanitised before its pictures are uploaded (only allowed raster data: URLs remain); the canvas sanitises again
      const { doc, dropped } = sanitizeDrawingDocument(raw, store.imageOrigins());
      await showAsEdit(session.canvas, doc, session.currentUser);
      await reportDropped(dropped);
    }

    /** A foreign SVG is ADDED to the open drawing (one group); its embedded pictures are uploaded right away. */
    async function importForeignSvg(svg: string): Promise<void> {
      const session = editorSession();
      if (!session) return;
      const dropped = await session.canvas.importSvg(svg);
      if (dropped.includes(SVG_DROPPED_INVALID)) throw new ImportProblem(store.i18n.import_invalid());
      const doc = session.canvas.flush();
      if (doc && stripDataUrls(doc).dataUrls.length > 0) {
        try {
          await showAsEdit(session.canvas, doc, session.currentUser);
        } catch (ex) {
          // the pictures stay in the drawing; the next save uploads them (or fails visibly) — nothing is lost
          console.warn('DrawingStore.import: embedded pictures not uploaded yet:', ex);
        }
      }
      await reportDropped(dropped);
    }

    /** A picture is uploaded into the drawings folder and placed by its URL (never as base64). */
    async function importRaster(file: File): Promise<void> {
      const session = editorSession();
      if (!session) return;
      const url = await store.drawingFileService.uploadImage(file, session.currentUser);
      await session.canvas.addImage(url);
    }

    /** Why a file cannot be imported (a sentence for the toast), or undefined when it can be tried. */
    function importRefusal(file: File): string | undefined {
      const kind = classifyImport(file);
      if (kind === 'unsupported') return store.i18n.import_unsupported();
      if (importTooLarge(file, kind)) return fill(store.i18n.import_tooLarge(), { max: MAX_IMPORT_BYTES[kind] / MB });
      if (typeof navigator !== 'undefined' && !navigator.onLine) return store.i18n.import_offline();
      return undefined;
    }

    async function importFile(file: File): Promise<void> {
      const refusal = importRefusal(file);
      if (refusal) throw new ImportProblem(refusal);
      const kind = classifyImport(file);
      if (kind === 'raster') return importRaster(file);
      const text = await file.text();
      if (kind === 'svg') {
        const native = readMetadataFromSvg(text);   // an exported drawing: its document wins (lossless round trip)
        return native ? importNative(native) : importForeignSvg(text);
      }
      let raw: DrawingDocument;
      try {
        raw = migrateDrawingDocument(JSON.parse(text));
      } catch {
        throw new ImportProblem(store.i18n.import_invalid());
      }
      return importNative(raw);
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
        baseDocumentKey: store.baseKey(),   // the version the edits are based on, not the cached pointer
        content: doc,
      });
    }

    async function clearDraft(drawingKey: string): Promise<void> {
      if (personKey()) await store.draftService.clear(drawingKey, personKey());
    }

    function errorMessage(ex: unknown, fallback: string): string {
      if (!(ex instanceof Error)) return fallback;
      if (ex.message === DRAWINGS_FOLDER_MISSING) return store.fileI18n.folderMissing();
      if (ex.message === DRAWING_IMAGES_TOO_LARGE) return store.fileI18n.imagesTooLarge();
      return fallback;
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
        return { drawing, currentUser, canvas, doc, svg: canvas.exportSvg(), png, epoch: store.session.epoch };
      } catch (ex) {
        console.error('DrawingStore.save: export failed:', ex);
        return undefined;
      }
    }

    /** Writes one snapshot as a version. Resolves false when nothing could be written (the draft keeps the edits). */
    async function writeVersion(snapshot: VersionSnapshot | 'unchanged' | undefined, options?: SaveVersionOptions): Promise<boolean> {
      if (snapshot === 'unchanged') return true;
      if (!snapshot) return false;
      const { drawing, currentUser } = snapshot;
      // content of an earlier load, or of a copy / reload not reconciled yet: the draft keeps it
      if (snapshot.epoch !== store.session.epoch || !store.writable()) return false;
      // a save queued before this one may have written the same content already
      if (!shouldWriteVersion(snapshot.doc, store.savedPayload())) return true;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return false;

      const payload = drawingPayload(snapshot.doc);
      patchState(store, { saving: true });
      try {
        const png = await snapshot.png;
        // R24: written only while the drawing still points at the version this content is based on
        const key = await store.drawingFileService.saveVersion(drawing, snapshot.doc, snapshot.svg, png, currentUser, { ...options, baseKey: store.baseKey() });
        const pending = drawingPayload(store.current() ?? snapshot.doc) !== payload;   // edits made while saving
        patchState(store, {
          baseKey: key,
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
        if (ex instanceof Error && ex.message === DRAWING_STALE_BASE) {
          // another version became current meanwhile: nothing was written; keep the edits as a draft, reload the
          // server version (the load offers the draft) — read-only until then
          store.session.staleBase = true;
          if (store.session.leaving) {
            // the page is gone (or going): only the draft — offered at the next open, or on return (`enterEditor`)
            await saveDraft(store.current() ?? snapshot.doc);
            return false;
          }
          patchState(store, { reloading: true });
          await saveDraft(store.current() ?? snapshot.doc);
          await store.alertService.showToast(store.fileI18n.staleBase());
          void reconnect();
          return false;
        }
        console.error('DrawingStore.save: version not written:', ex);
        await store.alertService.showToast(errorMessage(ex, store.i18n.editor_saveError()));
        return false;
      } finally {
        patchState(store, { saving: false });
      }
    }

    /** Queues a write behind the running ones (one version at a time; each re-checks the payload). */
    function enqueue(snapshot: VersionSnapshot | 'unchanged' | undefined, options?: SaveVersionOptions): Promise<boolean> {
      store.session.pending++;
      const run = (): Promise<boolean> => writeVersion(snapshot, options);
      const next = store.session.queue.then(run, run).finally(() => store.session.pending--);
      store.session.queue = next;
      return next;
    }

    /**
     * Loads a version into the editor (see `loadCurrent`). The content stays read-only (`loadedFromCopy` /
     * `reloading`) until the final patch, so no save runs on a half-switched editor.
     */
    async function loadDrawing(documentKey?: string): Promise<void> {
      const drawing = store.drawing();
      if (!drawing || store.loadedKey() === drawing.okey) return;
      const key = documentKey ?? drawing.documentKey ?? '';
      store.session.epoch++;   // snapshots of the previous content are never written
      patchState(store, { loadedKey: drawing.okey, loadError: false });
      let content: DrawingDocument;
      let currentVersion: DocumentModel | undefined;
      let fromCopy = '';
      try {
        if (key) {
          currentVersion = await store.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, key);
          content = await store.drawingFileService.loadVersion(drawing.okey, key);
        } else {
          content = createEmptyDrawingDocument(drawing.width ?? 1600, drawing.height ?? 900);
        }
      } catch (ex) {
        // no connection: the copy of a pinned drawings folder, if there is one (§12) — never for a denial or a
        // missing/invalid version, which must show as such
        const online = typeof navigator === 'undefined' || navigator.onLine;
        const copy = key && isConnectivityFailure(ex, online) ? await loadOfflineCopy(drawing, key) : undefined;
        if (!copy) {
          console.error(`DrawingStore.loadCurrent(${drawing.okey}):`, ex);
          patchState(store, { loadError: true, current: undefined, currentVersion, loadedFromCopy: '' });
          return;
        }
        content = copy.content;
        currentVersion = currentVersion ?? copy.version;
        fromCopy = key;
      }
      const payload = drawingPayload(content);
      patchState(store, {
        current: content, currentVersion, savedPayload: payload, unsavedSince: undefined, loadedFromCopy: fromCopy, baseKey: key,
      });

      if (!personKey() || !canEditDrawing(drawing, store.currentUser())) return;
      const draft = await store.draftService.load(drawing.okey, personKey());
      if (!draft) return;
      const offer = draftOffer(draft, drawing.okey, key, payload);
      if (offer === 'none') {
        await clearDraft(drawing.okey);   // nothing in it that the loaded version lacks
        return;
      }
      const question = offer === 'same-base' ? store.i18n.editor_draftRestore() : store.i18n.editor_draftRestoreOther();
      if (await store.alertService.confirm(question, true)) {
        patchState(store, { current: draft.content, unsavedSince: Date.now() });
      } else {
        await clearDraft(drawing.okey);   // the user chose to drop it
      }
    }

    /**
     * A load other code can wait for (a reconnect decides only after the running load). Only a load that actually
     * starts is tracked: a call for the content already loaded (or loading) returns the running load, if any.
     */
    function trackedLoad(documentKey?: string): Promise<void> {
      const drawing = store.drawing();
      if (!drawing || store.loadedKey() === drawing.okey) return store.session.loading ?? Promise.resolve();
      const run = loadDrawing(documentKey);
      store.session.loading = run;
      return run.finally(() => {
        if (store.session.loading === run) store.session.loading = undefined;
      });
    }

    /** The drawing's version pointer as the SERVER has it; undefined when it cannot be read (or the drawing is gone). */
    async function serverDocumentKey(drawingKey: string): Promise<string | undefined> {
      try {
        const stored = await store.firestoreService.readObjectStrict<DrawingModel>(`${DrawingCollection}/${drawingKey}`);
        return stored ? (stored.documentKey ?? '') : undefined;
      } catch {
        return undefined;
      }
    }

    /** Reloads the server version; unsaved edits go to the draft first, and the load offers it. Read-only meanwhile. */
    async function reloadFromServer(documentKey: string): Promise<void> {
      patchState(store, { reloading: true });
      try {
        const current = store.current();
        if (store.unsavedSince() !== undefined && current) await saveDraft(current);
        patchState(store, { loadedKey: '', unsavedSince: undefined });   // the draft holds the edits: nothing to save
        await trackedLoad(documentKey);
      } finally {
        patchState(store, { reloading: false });
      }
    }

    /** One reconcile pass (see `reconnect`). */
    async function reconcileOnce(): Promise<void> {
      if (store.session.loading) await store.session.loading;   // an event during a load: decide on its outcome
      const drawing = store.drawing();
      if (!drawing) return;
      const stale = store.session.staleBase;
      const failed = store.loadError();
      const copyKey = store.loadedFromCopy();
      if (!stale && !failed && !copyKey) return;
      const serverKey = await serverDocumentKey(drawing.okey);
      // the last await: from here on the state is the one decided on
      if (store.drawing()?.okey !== drawing.okey || store.session.loading) return;
      if (stale) {
        if (serverKey === undefined) {
          patchState(store, { reloading: false });   // the next save checks again (R24)
          return;
        }
        store.session.staleBase = false;
        await reloadFromServer(serverKey);
        return;
      }
      if (failed) {
        if (!store.loadError()) return;
        patchState(store, { loadedKey: '', loadError: false });
        await trackedLoad(serverKey);
        return;
      }
      if (store.loadedFromCopy() !== copyKey) return;
      switch (reconnectStep({ copyKey, serverDocumentKey: serverKey })) {
        case 'stay': return;
        case 'enable': patchState(store, { loadedFromCopy: '' }); return;   // baseKey is already copyKey
        case 'reload': if (serverKey !== undefined) await reloadFromServer(serverKey);
      }
    }

    function reconnect(): Promise<void> {
      if (store.session.reconnecting) {
        store.session.reconnectAgain = true;
        return store.session.reconnecting;
      }
      const run = (async () => {
        do {
          store.session.reconnectAgain = false;
          await reconcileOnce();
        } while (store.session.reconnectAgain && (typeof navigator === 'undefined' || navigator.onLine));
      })().finally(() => {
        store.session.reconnecting = undefined;
      });
      store.session.reconnecting = run;
      return run;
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
        const roles = store.appStore.getCategory('roles');
        // dynamic import: the modal is only loaded when it opens
        const { DrawingEditModal } = await import('./drawing-edit.modal');
        const modal = await store.modalController.create({
          component: DrawingEditModal,
          componentProps: {
            drawing,
            // R5: no public view role without content manager rights, no edit role the user does not hold;
            // an existing drawing keeps showing the roles it has
            viewRoles: drawingRoleOptions(roles, 'view', store.currentUser(), isNew ? undefined : drawing.roleNeeded),
            editRoles: drawingRoleOptions(roles, 'edit', store.currentUser(), isNew ? undefined : effectiveEditRole(drawing)),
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

      /**
       * Downloads the drawing as SVG (re-imports editable). In the editor: the canvas export (what is shown, saved or
       * not). Elsewhere: the current version's stored SVG — only after the version check and cleaned like an import
       * (the folder is member-writable: stored bytes are never handed out as they are, S10).
       */
      async exportSvg(drawing: DrawingModel): Promise<void> {
        await this.exportDrawing(drawing, 'svg');
      },

      /**
       * Downloads the drawing as SVG (re-imports editable), as editable file (`.okrdraw.json`) or as picture (PNG 2×).
       * In the editor: from the canvas (what is shown, saved or not; sanitised there). Elsewhere: the current version's
       * stored files — only after the version check and cleaned like an import (the folder is member-writable: stored
       * bytes are never handed out as they are, S10). PNG needs the open editor.
       */
      async exportDrawing(drawing: DrawingModel, format: DrawingExportFormat): Promise<void> {
        if (format === 'pdf') {
          await this.exportPdf(drawing);
          return;
        }
        const open = store.drawingKey() === drawing.okey ? store.session.canvas : undefined;
        const canvas = open?.flush() ? open : undefined;   // undefined while a document loads
        if (!canvas && (!drawing.documentKey || format === 'png')) {
          await store.alertService.showToast(store.i18n.export_noVersion());
          return;
        }
        const fileName = drawingFileName(drawing.name, format);
        try {
          if (format === 'png') {
            if (!canvas) throw new Error('DrawingStore.exportDrawing: png needs the editor.');
            await downloadBlob(await canvas.exportPng(EXPORT_PNG_SCALE), fileName);
          } else if (format === 'svg') {
            const svg = canvas ? canvas.exportSvg() : await cleanStoredSvg(drawing, drawing.documentKey ?? '');
            await downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), fileName);
          } else {
            const doc = canvas ? withoutMeta(canvas.getDocument()) : await cleanStoredDocument(drawing, drawing.documentKey ?? '');
            await downloadBlob(new Blob([JSON.stringify(doc)], { type: DRAWING_FILE_MIMETYPE }), fileName);
          }
        } catch (ex) {
          console.error(ex);
          await store.alertService.showToast(store.i18n.export_error());
        }
      },

      /**
       * «Als PDF herunterladen»: the current saved version as an A4 PDF, printed by `generateDocument` (spec 1.239 §9.3) —
       * the function reads the drawing and checks the rights itself. In the open editor, unsaved changes are saved first,
       * so the PDF shows what is on screen. The PDF is fetched into a download; should that fail, it opens in a new tab.
       */
      async exportPdf(drawing: DrawingModel): Promise<void> {
        if (store.drawingKey() === drawing.okey && store.session.canvas) {
          await this.save();   // the function reads the drawing itself: a version written now is the one it prints
        } else if (!drawing.documentKey) {
          await store.alertService.showToast(store.i18n.export_noVersion());
          return;
        }
        const fileName = drawingFileName(drawing.name, 'pdf');
        let url: string;
        try {
          url = await store.drawingFileService.exportPdf(drawing.okey);
        } catch (ex) {
          const { code = '', details } = (ex ?? {}) as { code?: string; details?: { reason?: string } };
          if (code.endsWith('resource-exhausted')) {
            await store.alertService.showToast(store.i18n.export_pdfTooSoon());
          } else if (details?.reason === 'drawing-too-large') {
            await store.alertService.showToast(store.i18n.export_pdfTooLarge());
          } else if (details?.reason === 'drawing-empty') {
            await store.alertService.showToast(store.i18n.export_noVersion());
          } else {
            console.error(ex);
            await store.alertService.showToast(store.i18n.export_error());
          }
          return;
        }
        try {
          await downloadFile(url, fileName);
        } catch {
          window.open(url, '_blank');
        }
      },

      /******************************** import ******************************************* */
      /** «Datei importieren»: picks a picture, SVG or editable drawing through the file-source picker. */
      async pickImport(): Promise<void> {
        if (!store.filePicker || !editorSession()) return;
        const files = await store.filePicker.pickFiles({ preset: 'document', multiple: false, mimeTypes: DRAWING_IMPORT_MIMETYPES });
        await this.importFiles(files);
      },

      /**
       * «Als neue Zeichnung importieren»: picks a file, asks for the new drawing's name and rights (the normal create
       * dialog), opens it, and its editor imports the file once the canvas has loaded (`importPending`) — through the
       * same sanitising import path as every other import.
       */
      async importAsNew(): Promise<void> {
        if (!store.filePicker) return;
        const [file] = await store.filePicker.pickFiles({ preset: 'document', multiple: false, mimeTypes: DRAWING_IMPORT_MIMETYPES });
        if (!file) return;
        const refusal = importRefusal(file);   // before a drawing is created for a file that cannot be used
        if (refusal) {
          await store.alertService.showToast(refusal);
          return;
        }
        const created = await this.edit(new DrawingModel(store.tenantId()));
        if (!created?.okey) return;
        store.importHandoff.put(created.okey, file);
        await this.open(created);
      },

      /** Imports the file handed over for this drawing by `importAsNew` (called when the editor's canvas has loaded). */
      async importPending(): Promise<void> {
        const file = store.importHandoff.take(store.drawingKey());
        if (file) await this.importFiles([file]);
      },

      /** The canvas' image tool: picks one picture and places it. */
      async pickImage(): Promise<void> {
        if (!store.filePicker || !editorSession()) return;
        const files = await store.filePicker.pickFiles({ preset: 'image', multiple: false, mimeTypes: RASTER_IMPORT_MIMETYPES });
        await this.importFiles(files);
      },

      /**
       * Imports picked, pasted or dropped files into the open drawing, one after the other: a picture is uploaded and
       * placed, a foreign SVG is added (sanitised; a message names what was left out), an editable drawing replaces the
       * content after asking. Nothing is stored as it came in — every import passes the sanitisers (spec 1.239 §9.1).
       */
      async importFiles(files: File[]): Promise<void> {
        for (const file of files) {
          if (store.busy()) return;
          try {
            await importFile(file);
          } catch (ex) {
            console.error(`DrawingStore.importFiles(${file.name}):`, ex);
            const message = ex instanceof ImportProblem ? ex.message : errorMessage(ex, store.i18n.import_error());
            await store.alertService.showToast(message);
          }
        }
      },

      /******************************** editor ******************************************* */
      setDrawingKey(drawingKey: string): void {
        if (drawingKey === store.drawingKey()) return;
        // a stale save or a leave of the previous drawing must not reload or silence this one
        store.session.staleBase = false;
        store.session.leaving = false;
        patchState(store, { ...initialState, listId: store.listId(), drawingKey });
      },

      attachCanvas(canvas: DrawingCanvasPort | undefined): void {
        store.session.canvas = canvas;
      },

      /** The editor page is (again) in front: a stale save noticed while it was away reloads now. */
      enterEditor(): void {
        store.session.leaving = false;
        if (store.session.staleBase) {
          patchState(store, { reloading: true });
          void reconnect();
        }
      },

      /** The editor page is leaving: what a late stale save finds goes to the draft only. */
      leaveEditor(): void {
        store.session.leaving = true;
      },

      /**
       * Loads the current version of the open drawing (once per drawing) and offers a newer local draft.
       * A failed load leaves `current` empty, so no canvas opens that could overwrite the drawing.
       * @param documentKey the version to load, as read from the server (a reconnect); default: the drawing's pointer
       */
      loadCurrent(documentKey?: string): Promise<void> {
        return trackedLoad(documentKey);
      },

      /**
       * Back online, back in the foreground, or a save found a newer version (R24): load again what failed, reconcile
       * content from the offline copy and reload after a stale save — always on the pointer the server has. One at a
       * time: a call while one runs is folded into it (and runs it once more when it asked for that).
       */
      reconnect(): Promise<void> {
        return reconnect();
      },

      /** A (debounced) change from the canvas: keep it, autosave the draft, write a version when due. */
      async onDrawingChange(doc: DrawingDocument): Promise<void> {
        const changed = drawingPayload(doc) !== store.savedPayload();
        patchState(store, { current: doc, unsavedSince: changed ? (store.unsavedSince() ?? Date.now()) : undefined });
        if (!changed) return;
        await saveDraft(doc);
        await this.saveIfDue();
      },

      /** Writes a version after 5 minutes of active editing — not while a write or restore runs (the next check comes). */
      async saveIfDue(): Promise<void> {
        if (store.session.pending > 0 || store.restoring()) return;
        if (isVersionDue(store.unsavedSince(), Date.now())) await this.save();
      },

      /**
       * Writes the canvas content as a new version when it changed (on leave, periodically, before a restore).
       * Saves run one after another. Resolves false when the content could not be written (the draft keeps it).
       */
      save(): Promise<boolean> {
        // content from the offline copy or a reload in progress is never written (the draft keeps the edits)
        if (!store.writable()) return Promise.resolve(false);
        return enqueue(takeSnapshot());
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
       * «Diese Version wiederherstellen»: loads an older version into the canvas and writes it as the new current
       * version through the normal save path (`restoredFrom`; the chain is never rewritten). Pending edits are written
       * first — when that fails nothing is replaced. The old version's stored SVG/PNG are never reused (R14): the
       * native file is read after the version check, sanitised by the canvas, and exported afresh.
       */
      async restore(documentKey: string): Promise<void> {
        const drawing = store.drawing();
        const currentUser = store.currentUser();
        if (!drawing || !currentUser || !canEditDrawing(drawing, currentUser) || store.busy()) return;
        if (!await store.alertService.confirm(store.i18n.editor_restoreConfirm(), true)) return;
        if (store.busy()) return;   // a second confirmation that was open at the same time
        patchState(store, { restoring: true });
        try {
          if (typeof navigator !== 'undefined' && !navigator.onLine) throw new Error('offline');
          if (!(await this.save())) return;   // pending edits could not be written: keep them, replace nothing
          const canvas = store.session.canvas;
          if (!canvas) throw new Error('no canvas');
          const content = migrateDrawingDocument(await (await versionFile(drawing, documentKey, 'native')).json());
          if (!(await canvas.loadDocument(content))) throw new Error('version could not be shown');
          const shown = canvas.getDocument();
          patchState(store, { current: shown, unsavedSince: store.unsavedSince() ?? Date.now() });
          await saveDraft(shown);   // if the write fails, the restored content is kept locally
          const snapshot = takeSnapshot();
          if (snapshot === undefined) throw new Error('snapshot failed');
          // writeVersion shows its own error toast
          if (await enqueue(snapshot, { restoredFrom: documentKey })) await store.alertService.showToast(store.i18n.editor_restoreConf());
        } catch (ex) {
          console.error(`DrawingStore.restore(${documentKey}):`, ex);
          await store.alertService.showToast(errorMessage(ex, store.i18n.editor_restoreError()));
        } finally {
          patchState(store, { restoring: false });
        }
      },
    };
  }),
);

/** The origins a drawing may load images from: the app itself and imgix (as `DrawingCanvas` allows them). */
function imageOriginsOf(imgixBaseUrl: string): string[] {
  const origins = [globalThis.location?.origin].filter((o): o is string => !!o && o !== 'null');
  try {
    origins.push(new URL(imgixBaseUrl).origin);
  } catch {
    /* no imgix configured */
  }
  return origins;
}
