import { Injectable, inject } from '@angular/core';
import { doc } from 'firebase/firestore';

import { UploadService } from '@okr/avatar-data-access';
import { buildDocumentModel, getDocumentIndex } from '@okr/content-document-util';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import {
  DocumentCollection, DocumentModel, DocumentModelName, DocumentRendering, DrawingCollection, DrawingModel,
  FolderCollection, FolderModel, UserModel,
} from '@okr/shared-models';
import { addIndexElement, getDeletePatch, removeUndefinedFields } from '@okr/shared-util-core';

import {
  DRAWING_FILE_EXTENSION, DRAWING_FILE_MIMETYPE, DrawingDocument, drawingPayload, migrateDrawingDocument, toSvgWithMetadata,
} from '@okr/instruments-vectordraw-util';
import { PFX } from './scope';

/** Name of the one folder per tenant that holds every drawing version (spec 1.239 §6). */
export const DRAWINGS_FOLDER_NAME = 'drawings';
/** `DocumentModel.type` of a drawing version. */
export const DRAWING_DOCUMENT_TYPE = 'drawing';
/** Prefix of `DocumentModel.notes` on a version written by «Diese Version wiederherstellen» (read by the cleanup). */
export const RESTORED_FROM_PREFIX = 'restoredFrom:';
const RENDERING_GENERATOR = 'okr-vectordraw';
const MAX_CHAIN = 5000;

export interface SaveVersionOptions {
  /** okey of the version this save restores; recorded as `notes: 'restoredFrom:<key>'`. */
  restoredFrom?: string;
  /** the editor: author of the version document, `updatedBy` on the drawing. */
  currentUser?: UserModel;
}

/**
 * Versions of a drawing (spec 1.239 §6): one immutable `DocumentModel` per save, chained by
 * `priorVersionKey`, in the tenant's `drawings` folder. The drawing points at the current one.
 */
@Injectable({
  providedIn: 'root',
})
export class DrawingFileService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly uploadService = inject(UploadService);
  private readonly i18n = inject(I18nService).translateAll({
    upload_title: PFX + 'version.upload',
  });

  /** tenantId → folder key; the promise is memoised so concurrent first calls create one folder. */
  private readonly folderKeys = new Map<string, Promise<string>>();
  /** documentKey → canonical payload. A version file never changes, so this never goes stale. */
  private readonly payloads = new Map<string, string>();

  /*-------------------------- FOLDER --------------------------------*/
  /**
   * The key of the tenant's `drawings` folder, created on first use. Found by name + tenant (not a
   * generated key), so another device finds the same folder; if two devices did create one at the same
   * moment, every device settles on the smallest key.
   */
  public ensureDrawingsFolder(tenantId: string): Promise<string> {
    let pending = this.folderKeys.get(tenantId);
    if (!pending) {
      pending = this.findOrCreateFolder(tenantId);
      this.folderKeys.set(tenantId, pending);
      // a failed lookup or create must not stick: the next call tries again
      pending.catch(() => this.folderKeys.delete(tenantId));
    }
    return pending;
  }

  private async findOrCreateFolder(tenantId: string): Promise<string> {
    // strict: «could not read» must not look like «no folder» — that would create a duplicate
    const found = await this.firestoreService.getDataOnceStrict<FolderModel>(FolderCollection, [
      { key: 'isArchived', operator: '==', value: false },
      { key: 'tenants', operator: 'array-contains', value: tenantId },
      { key: 'name', operator: '==', value: DRAWINGS_FOLDER_NAME },
    ]);
    if (found.length > 0) return found.map((f) => f.okey).sort()[0];

    const folder = new FolderModel(tenantId);
    folder.name = DRAWINGS_FOLDER_NAME;
    folder.title = DRAWINGS_FOLDER_NAME;
    folder.index = addIndexElement('', 'n', DRAWINGS_FOLDER_NAME);
    const key = await this.firestoreService.createModel<FolderModel>(FolderCollection, folder, undefined, undefined, undefined, true);
    if (!key) throw new Error(`DrawingFileService: the ${DRAWINGS_FOLDER_NAME} folder of ${tenantId} could not be created.`);
    return key;
  }

  /*-------------------------- SAVE --------------------------------*/
  /**
   * Writes a new version of a drawing and makes it current:
   * upload JSON + SVG + PNG → (one transaction) new version document → drawing pointer → archive the previous version.
   *
   * The previous version is the one the drawing points at INSIDE the transaction (a server read), not the
   * one the editor opened: two saves (two devices, two tabs) then chain one after the other.
   * Unchanged content (same payload as the current version, `meta` ignored) writes nothing.
   * @param svg the plain SVG of the canvas; the native document is embedded here
   * @returns the key of the new current version, or the current key when nothing changed
   */
  public async saveVersion(drawing: DrawingModel, content: DrawingDocument, svg: string, png: Blob, opts: SaveVersionOptions = {}): Promise<string> {
    const tenantId = this.env.tenantId;
    const payload = drawingPayload(content);

    // a server read (readModelOnce), not firstValueFrom(readModel()) — that replays a cached snapshot
    const stored = await this.firestoreService.readModelOnce<DrawingModel>(DrawingCollection, drawing.okey);
    const currentKey = stored?.documentKey ?? drawing.documentKey;
    if (currentKey && await this.payloadOf(currentKey) === payload) return currentKey;

    const folderKey = await this.ensureDrawingsFolder(tenantId);
    const savedAt = new Date().toISOString();
    const fileContent: DrawingDocument = { ...this.withoutMeta(content), meta: { drawingKey: drawing.okey, savedAt } };
    const basePath = `tenant/${tenantId}/${DocumentModelName}/${drawing.okey}-${savedAt.replace(/[:.]/g, '-')}`;
    const jsonPath = basePath + DRAWING_FILE_EXTENSION;
    const svgPath = basePath + '.svg';
    const pngPath = basePath + '.png';
    const baseName = basePath.substring(basePath.lastIndexOf('/') + 1);
    const jsonFile = new File([JSON.stringify(fileContent)], baseName + DRAWING_FILE_EXTENSION, { type: DRAWING_FILE_MIMETYPE });
    const svgFile = new File([toSvgWithMetadata(svg, this.withoutMeta(content))], baseName + '.svg', { type: 'image/svg+xml' });
    const pngFile = new File([png], baseName + '.png', { type: 'image/png' });

    const urls = await this.uploadService.uploadFiles([
      { file: jsonFile, fullPath: jsonPath },
      { file: svgFile, fullPath: svgPath },
      { file: pngFile, fullPath: pngPath },
    ], this.i18n.upload_title());
    if (!urls || urls.length !== 3 || urls.some((u) => !u)) {
      throw new Error(`DrawingFileService.saveVersion(${drawing.okey}): the upload failed.`);
    }

    const version = await buildDocumentModel(jsonFile, tenantId, jsonPath, urls[0] as string, opts.currentUser);
    version.type = DRAWING_DOCUMENT_TYPE;
    version.title = drawing.name;
    version.altText = drawing.name;
    version.folderKeys = [folderKey];
    version.version = savedAt;
    version.isArchived = false;
    version.renderings = [
      this.rendering('svg', svgPath, svgFile),
      this.rendering('png', pngPath, pngFile),
    ];
    if (opts.restoredFrom) version.notes = RESTORED_FROM_PREFIX + opts.restoredFrom;
    version.index = getDocumentIndex(version);

    const newKey = await this.commitVersion(drawing.okey, version, savedAt, opts.currentUser?.personKey ?? '');
    this.payloads.set(newKey, payload);
    return newKey;
  }

  /**
   * One transaction: read the drawing (server) and its current version, then write the new version
   * (linked to that current one), move the pointer and archive the previous version. Retried by
   * Firestore when another save changed the drawing in between.
   */
  private async commitVersion(drawingKey: string, version: DocumentModel, savedAt: string, personKey: string): Promise<string> {
    const tenantId = this.env.tenantId;
    const db = this.firestoreService.firestore;
    const newKey = version.okey;
    const drawingRef = doc(db, `${DrawingCollection}/${drawingKey}`);
    const newRef = doc(db, `${DocumentCollection}/${newKey}`);

    await this.firestoreService.runTransactionWithRetry(`DrawingFileService.saveVersion(${drawingKey})`, async (tx) => {
      const drawingSnap = await tx.get(drawingRef);
      if (!drawingSnap.exists()) throw new Error(`DrawingFileService.saveVersion: drawing ${drawingKey} does not exist.`);
      const current = drawingSnap.data() as Partial<DrawingModel>;
      const priorKey = current.documentKey ?? '';
      // the okey is the hash of a file that carries this drawing's key and the save time: never taken
      if ((await tx.get(newRef)).exists()) throw new Error(`DrawingFileService.saveVersion: version ${newKey} exists already.`);
      const priorRef = priorKey ? doc(db, `${DocumentCollection}/${priorKey}`) : undefined;
      const priorSnap = priorRef ? await tx.get(priorRef) : undefined;

      const data: Partial<DocumentModel> = { ...version, priorVersionKey: priorKey };
      delete data.okey;   // the document id, never stored
      tx.set(newRef, removeUndefinedFields(structuredClone(data)));
      tx.update(drawingRef, {
        documentKey: newKey,
        versionCount: (current.versionCount ?? 0) + 1,
        updatedAt: savedAt,
        updatedBy: personKey,
      });
      if (priorRef && priorSnap?.exists()) {
        const archive = getDeletePatch((priorSnap.data() as Partial<DocumentModel>).tenants, tenantId);
        if (Object.keys(archive).length > 0) tx.update(priorRef, archive);
      }
    });
    return newKey;
  }

  private rendering(format: string, fullPath: string, file: File): DocumentRendering {
    return { format, fullPath, mimeType: file.type, size: file.size, generator: RENDERING_GENERATOR };
  }

  private withoutMeta(content: DrawingDocument): DrawingDocument {
    const rest = { ...content };
    delete rest.meta;
    return rest;
  }

  /** Payload of a stored version; undefined when it cannot be read (then the save goes ahead). */
  private async payloadOf(documentKey: string): Promise<string | undefined> {
    const known = this.payloads.get(documentKey);
    if (known !== undefined) return known;
    try {
      return drawingPayload(await this.loadVersion(documentKey));
    } catch {
      return undefined;
    }
  }

  /*-------------------------- LOAD --------------------------------*/
  /** Reads the native file of a version and migrates it to the current format. Rejects when it cannot. */
  public async loadVersion(documentKey: string): Promise<DrawingDocument> {
    const version = await this.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, documentKey);
    if (!version?.url) throw new Error(`DrawingFileService.loadVersion: version ${documentKey} not found.`);
    const response = await fetch(version.url);
    if (!response.ok) throw new Error(`DrawingFileService.loadVersion(${documentKey}): HTTP ${response.status}`);
    const content = migrateDrawingDocument(await response.json());
    this.payloads.set(documentKey, drawingPayload(content));
    return content;
  }

  /**
   * The versions of a drawing, newest first: walks `priorVersionKey` from the current version.
   * Stops at a missing link or a cycle (the cleanup relinks the chain past thinned versions).
   */
  public async listVersions(drawing: DrawingModel): Promise<DocumentModel[]> {
    const versions: DocumentModel[] = [];
    const seen = new Set<string>();
    let key = drawing.documentKey;
    while (key && !seen.has(key) && versions.length < MAX_CHAIN) {
      seen.add(key);
      const version = await this.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, key);
      if (!version) break;
      versions.push(version);
      key = version.priorVersionKey;
    }
    return versions;
  }
}
