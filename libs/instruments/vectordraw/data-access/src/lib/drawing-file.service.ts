import { Injectable, inject } from '@angular/core';
import { doc } from 'firebase/firestore';

import { UploadService } from '@okr/avatar-data-access';
import { buildDocumentModel, getDocumentIndex } from '@okr/content-document-util';
import { activeFirebaseApp, ENV, getBkStorage } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import {
  DocumentCollection, DocumentModel, DocumentRendering, DrawingCollection, DrawingModel,
  FolderCollection, FolderModel, UserModel,
} from '@okr/shared-models';
import { addIndexElement, getDeletePatch, removeUndefinedFields, resolveMimeType } from '@okr/shared-util-core';

import {
  bytesToBase64, DRAWING_FILE_EXTENSION, DRAWING_FILE_MIMETYPE, DRAWING_IMAGE_PREFIX, DrawingDocument,
  DrawingInlineBudget, drawingImagePath, drawingPayload, drawingSvgPath, drawingVersionBasePath, drawingVersionPathPrefix, isDrawingNativeVersionPath,
  findDrawingImageRefs, migrateDrawingDocument, replaceDataUrls, replaceDataUrlsInSvg, replaceSvgHrefs, stripDataUrls,
  isStaleDrawingBase, toSvgWithMetadata,
} from '@okr/instruments-vectordraw-util';
import { PFX } from './scope';

// the path rule lives in util (shared with the PDF mode of generateDocument); re-exported for existing callers
export { DRAWING_IMAGE_PREFIX, drawingImagePath, drawingSvgPath, drawingVersionBasePath, drawingVersionPathPrefix };

/** Name of the one folder per tenant that holds every drawing version (spec 1.239 §6). */
export const DRAWINGS_FOLDER_NAME = 'drawings';
/** `DocumentModel.type` of a drawing version. */
export const DRAWING_DOCUMENT_TYPE = 'drawing';
/** Prefix of `DocumentModel.notes` on a version written by «Diese Version wiederherstellen» (read by the cleanup). */
export const RESTORED_FROM_PREFIX = 'restoredFrom:';
const RENDERING_GENERATOR = 'okr-vectordraw';
const MAX_CHAIN = 5000;

/**
 * Message (an i18n key, translate it in the UI) when the drawings folder is missing and the caller may not
 * create it: only a content manager can (folders rule); the seed script creates it for every tenant.
 */
export const DRAWINGS_FOLDER_MISSING = PFX + 'folder.missing';
/**
 * Message (an i18n key) when the pictures of a drawing are too large to carry inside its SVG
 * (`DrawingInlineBudget`: 15 MB of pictures, 20 MB of SVG, 200 pictures): the version is not written, the draft keeps the content.
 */
export const DRAWING_IMAGES_TOO_LARGE = PFX + 'images.tooLarge';

/**
 * Message (an i18n key) of the error `saveVersion` rejects with when the drawing points at another version than the
 * one the editor's content is based on (R24): nothing was written; the caller keeps the edits as a draft and reloads.
 */
export const DRAWING_STALE_BASE = PFX + 'version.staleBase';

export interface SaveVersionOptions {
  /** okey of the version this save restores; recorded as `notes: 'restoredFrom:<key>'`. */
  restoredFrom?: string;
  /**
   * R24: the version the content is based on ('' = the drawing had none). When set, the save writes only while the
   * drawing (read from the server, and again inside the transaction) still points at it; else it rejects with
   * {@link DRAWING_STALE_BASE}. Unset = no check (the versions then chain one after the other).
   */
  baseKey?: string;
}

/** A raster `data:…;base64` URL as a file; throws for anything else (the sanitiser lets only these through). */
function dataUrlToFile(dataUrl: string): File {
  const match = RASTER_DATA_URL.exec(dataUrl);
  if (!match) throw new Error('DrawingFileService: unsupported embedded picture');
  const type = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const binary = atob(match[2].replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], `picture${DRAWING_IMAGE_EXTENSIONS[type]}`, { type });
}

/** Key of the tenant's drawings folder: fixed, so it is read by key and never found by a name a member could copy. */
export function drawingsFolderKey(tenantId: string): string {
  return `${tenantId}-${DRAWINGS_FOLDER_NAME}`;
}

/** Pictures a drawing can hold and their file extension (what the canvas can draw; no HEIC/TIFF). */
const DRAWING_IMAGE_EXTENSIONS: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const RASTER_DATA_URL = /^\s*data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]*)$/i;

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
  /** tenantId → folder key; the promise is memoised so concurrent first calls create one folder. */
  private readonly folderKeys = new Map<string, Promise<string>>();
  /** documentKey → canonical payload. A version file never changes, so this never goes stale. */
  private readonly payloads = new Map<string, string>();

  /*-------------------------- FOLDER --------------------------------*/
  /**
   * The key of the tenant's `drawings` folder (`<tenantId>-drawings`), created on first use (content managers
   * only; owner decision: `membersMayUpload`, so members with edit rights can save versions). Read by its fixed
   * key, so every device uses the same folder and a folder a member merely NAMED «drawings» is never picked up.
   * A folder under that key that a member owns (ownerKey set) is refused rather than used.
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
    const key = drawingsFolderKey(tenantId);
    // strict: «could not read» must not look like «no folder»
    const existing = await this.firestoreService.readObjectStrict<FolderModel>(`${FolderCollection}/${key}`);
    if (existing) return this.checkedFolder(key, existing);

    const folder = new FolderModel(tenantId);
    folder.okey = key;
    folder.name = DRAWINGS_FOLDER_NAME;
    folder.title = DRAWINGS_FOLDER_NAME;
    folder.membersMayUpload = true;
    folder.index = addIndexElement('', 'n', DRAWINGS_FOLDER_NAME);
    // a caller-chosen key: createModel refuses (undefined) when the folder exists already or the rules deny it
    const created = await this.firestoreService.createModel<FolderModel>(FolderCollection, folder, undefined, undefined, undefined, true);
    if (created) return created;
    // another device was faster: use its folder
    const raced = await this.firestoreService.readObjectStrict<FolderModel>(`${FolderCollection}/${key}`);
    if (raced) return this.checkedFolder(key, raced);
    // denied: the caller is no content manager
    throw new Error(DRAWINGS_FOLDER_MISSING);
  }

  private checkedFolder(key: string, folder: FolderModel): string {
    if (folder.name !== DRAWINGS_FOLDER_NAME || (folder.ownerKey ?? '') !== '') {
      throw new Error(`DrawingFileService: folders/${key} is not the drawings folder (name ${folder.name}, owner ${folder.ownerKey}).`);
    }
    return key;
  }

  /*-------------------------- IMAGES --------------------------------*/
  /**
   * Uploads a picture placed in a drawing (picked, pasted, dropped or embedded in an import): one file per content
   * (`drawing-image-<hash>.<ext>`, so the same picture is stored once) and one `DocumentModel` in the drawings folder.
   * A picture that is stored already is neither uploaded again (members may not overwrite these files — storage rules)
   * nor given a second document. Drawings reference pictures by URL, never as base64 (spec 1.239 §5).
   * @returns the imgix URL of the picture (an origin the canvas allows)
   */
  public async uploadImage(file: File, currentUser: UserModel): Promise<string> {
    const ext = DRAWING_IMAGE_EXTENSIONS[resolveMimeType(file.name, file.type)];
    if (!ext) throw new Error(`DrawingFileService.uploadImage: ${file.name} (${file.type}) is no picture a drawing can show.`);
    const tenantId = this.env.tenantId;
    const folderKey = await this.ensureDrawingsFolder(tenantId);
    const document = await buildDocumentModel(file, tenantId, '', '', currentUser);   // okey = content hash
    const fullPath = drawingImagePath(tenantId, document.okey, ext);
    const imgixUrl = `${this.env.services.imgixBaseUrl}/${fullPath}`;
    if (await this.uploadService.fileExistsQuietly(fullPath)) return imgixUrl;   // the same picture, placed again

    const [url] = await this.uploadService.uploadFilesQuietly([{ file, fullPath }]);
    if (await this.documentExists(document.okey)) return imgixUrl;   // the same bytes are a document elsewhere already
    document.fullPath = fullPath;
    document.url = url;
    document.folderKeys = [folderKey];
    document.index = getDocumentIndex(document);
    await this.firestoreService.createModel<DocumentModel>(DocumentCollection, document, undefined, undefined, currentUser, true);
    return imgixUrl;
  }

  /**
   * Whether `docs/<key>` exists. A document the caller may not read (another tenant's copy of the same bytes) counts
   * as existing: `createModel` would refuse it anyway, and loudly (DocumentExistsError is always reported).
   */
  private async documentExists(key: string): Promise<boolean> {
    try {
      return !!(await this.firestoreService.readObjectStrict(`${DocumentCollection}/${key}`));
    } catch {
      return true;
    }
  }

  /**
   * Uploads every `data:` picture of a document (each once) and puts its URL in the document AND the SVG (spec 1.239
   * review focus 2). Rejects when one cannot be uploaded: a version with base64 pictures is never written.
   * `pictures` maps each new URL back to the data URL it came from (the bytes are at hand: `inlinePictures` uses them).
   */
  public async uploadDataUrls(
    content: DrawingDocument, svg: string, currentUser: UserModel,
  ): Promise<{ content: DrawingDocument; svg: string; pictures: Record<string, string> }> {
    const { dataUrls } = stripDataUrls(content);
    if (dataUrls.length === 0) return { content, svg, pictures: {} };
    const uploaded: Record<string, string> = {};
    const pictures: Record<string, string> = {};
    for (const dataUrl of dataUrls) {
      uploaded[dataUrl] = await this.uploadImage(dataUrlToFile(dataUrl), currentUser);
      pictures[uploaded[dataUrl]] = dataUrl.trim();
    }
    return { content: replaceDataUrls(content, uploaded), svg: replaceDataUrlsInSvg(svg, uploaded), pictures };
  }

  /**
   * The SVG rendition made self-contained (R20): every picture of this tenant's drawings it references (imgix or Storage
   * URL) is put inline as a `data:` URL, because an SVG shown through `<img>` never loads an external picture. Bytes come
   * from `known` (pictures just uploaded) or from Storage (`getBytes`, never through imgix). Pictures of other sources
   * stay as they are. Rejects with `DRAWING_IMAGES_TOO_LARGE` past a `DrawingInlineBudget` cap (pictures, bytes, length counted per occurrence).
   */
  public async inlinePictures(svg: string, pictures: Record<string, string> = {}): Promise<string> {
    const { getBytes, ref } = await import('firebase/storage');
    const tenantId = this.env.tenantId;
    const bucket = activeFirebaseApp().options.storageBucket;
    const refs = findDrawingImageRefs(svg, tenantId, { bases: [this.env.services.imgixBaseUrl], buckets: bucket ? [bucket] : [] });
    if (refs.length === 0) return svg;
    if (!DrawingInlineBudget.picturesFit(refs)) throw new Error(DRAWING_IMAGES_TOO_LARGE);
    const budget = new DrawingInlineBudget(svg.length);
    const replacements: Record<string, string> = {};
    for (const picture of refs) {
      const known = pictures[picture.url] ?? pictures[picture.url.replace(/&amp;/g, '&')];
      let dataUrl: string;
      let byteLength: number;
      if (known) {
        dataUrl = known;
        byteLength = Math.floor((known.length - known.indexOf(',') - 1) * 3 / 4);
      } else {
        // at most one byte beyond the budget is read (the SDK cuts the download there): enough to know it is too much
        const bytes = new Uint8Array(await getBytes(ref(await getBkStorage(), picture.path), budget.remainingBytes() + 1));
        dataUrl = `data:${picture.mimeType};base64,${bytesToBase64(bytes)}`;
        byteLength = bytes.length;
      }
      // counted at every occurrence, before anything is replaced
      if (!budget.add(picture, byteLength, dataUrl)) throw new Error(DRAWING_IMAGES_TOO_LARGE);
      replacements[picture.url] = dataUrl;
    }
    return replaceSvgHrefs(svg, replacements);
  }

  /*-------------------------- SAVE --------------------------------*/
  /**
   * Writes a new version of a drawing and makes it current:
   * upload JSON + SVG + PNG → (one transaction) new version document → drawing pointer → archive the previous version.
   *
   * The previous version is the one the drawing points at INSIDE the transaction (a server read), not the
   * one the editor opened: two saves (two devices, two tabs) then chain one after the other.
   * Unchanged content (same payload as the current version, `meta` ignored) writes nothing.
   * Files are uploaded without the upload modal; when anything after the upload fails, they are removed again.
   * Embedded `data:` pictures are uploaded first and replaced by their URLs; when that fails, nothing is written.
   * The SVG rendition gets every picture inline again (`inlinePictures`, R20); too many picture bytes write nothing.
   * @param svg the plain SVG of the canvas; the native document is embedded here
   * @param currentUser the editor — required: the rules demand `authorKey` == the caller's personKey on a
   *        member's document, and it is `updatedBy` on the drawing
   * @returns the key of the new current version, or the current key when nothing changed
   */
  public async saveVersion(
    drawing: DrawingModel, original: DrawingDocument, originalSvg: string, png: Blob, currentUser: UserModel, opts: SaveVersionOptions = {},
  ): Promise<string> {
    const tenantId = this.env.tenantId;
    const { content, svg, pictures } = await this.uploadDataUrls(original, originalSvg, currentUser);
    const payload = drawingPayload(content);

    // a server read (readModelOnce), not firstValueFrom(readModel()) — that replays a cached snapshot
    const stored = await this.firestoreService.readModelOnce<DrawingModel>(DrawingCollection, drawing.okey);
    if (!stored && !drawing.documentKey) {
      // nothing to attach a version to: fail before anything is uploaded
      throw new Error(`DrawingFileService.saveVersion: drawing ${drawing.okey} does not exist.`);
    }
    const currentKey = stored?.documentKey ?? drawing.documentKey;
    if (currentKey && await this.payloadOf(drawing.okey, currentKey) === payload) return currentKey;
    // R24, early: nothing is uploaded for a save that would replace a version the editor never loaded
    if (stored && isStaleDrawingBase(stored.documentKey, opts.baseKey)) throw new Error(DRAWING_STALE_BASE);

    const folderKey = await this.ensureDrawingsFolder(tenantId);
    const savedAt = new Date().toISOString();
    const fileContent: DrawingDocument = { ...this.withoutMeta(content), meta: { drawingKey: drawing.okey, savedAt } };
    const basePath = drawingVersionBasePath(tenantId, drawing.okey, savedAt);
    const jsonPath = basePath + DRAWING_FILE_EXTENSION;
    const svgPath = drawingSvgPath(tenantId, drawing.okey, savedAt);
    const pngPath = basePath + '.png';
    const baseName = basePath.substring(basePath.lastIndexOf('/') + 1);
    const jsonFile = new File([JSON.stringify(fileContent)], baseName + DRAWING_FILE_EXTENSION, { type: DRAWING_FILE_MIMETYPE });
    // the SVG rendition carries its pictures inline (R20); the native file keeps the URLs
    const selfContained = await this.inlinePictures(svg, pictures);
    const svgFile = new File([toSvgWithMetadata(selfContained, this.withoutMeta(content))], baseName + '.svg', { type: 'image/svg+xml' });
    const pngFile = new File([png], baseName + '.png', { type: 'image/png' });

    const files = [jsonPath, svgPath, pngPath];
    let committing: DocumentModel | undefined;   // set once the transaction was sent: from then on its outcome is unknown
    try {
      const urls = await this.uploadService.uploadFilesQuietly([
        { file: jsonFile, fullPath: jsonPath },
        { file: svgFile, fullPath: svgPath },
        { file: pngFile, fullPath: pngPath },
      ]);

      const version = await buildDocumentModel(jsonFile, tenantId, jsonPath, urls[0], currentUser);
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

      committing = version;
      const newKey = await this.commitVersion(drawing.okey, version, content, savedAt, currentUser.personKey ?? '', opts.baseKey);
      this.payloads.set(newKey, payload);
      return newKey;
    } catch (ex) {
      if (!committing || (ex instanceof Error && ex.message === DRAWING_STALE_BASE)) {
        // nothing was sent to Firestore (also after a partial upload), or a stale base (R24) aborted the transaction
        // before any write: no document can point at these files
        await this.uploadService.deleteFilesQuietly(files);
        throw ex;
      }
      return this.settleFailedCommit(committing.okey, payload, files, ex);
    }
  }

  /**
   * The transaction failed as far as the client knows — but it may have committed on the server (an answer lost
   * to a network drop). The files are removed only when the server confirms the version document is absent;
   * deleting them under a live document would break that version for good, while an orphan is harmless.
   * @returns the version key when it was written after all; rejects (with the original error) otherwise
   */
  private async settleFailedCommit(versionKey: string, payload: string, files: string[], ex: unknown): Promise<string> {
    let stored: unknown;
    try {
      stored = await this.firestoreService.readObjectStrict(`${DocumentCollection}/${versionKey}`);
    } catch (readEx) {
      console.warn(`DrawingFileService.saveVersion: cannot tell whether docs/${versionKey} was written; its files are kept.`, readEx);
      throw ex;
    }
    if (stored) {
      this.payloads.set(versionKey, payload);
      return versionKey;
    }
    await this.uploadService.deleteFilesQuietly(files);
    throw ex;
  }

  /**
   * One transaction: read the drawing (server) and its current version, then write the new version
   * (linked to that current one), move the pointer and archive the previous version. Retried by
   * Firestore when another save changed the drawing in between.
   */
  private async commitVersion(
    drawingKey: string, version: DocumentModel, size: Pick<DrawingDocument, 'width' | 'height'>, savedAt: string, personKey: string, baseKey?: string,
  ): Promise<string> {
    const tenantId = this.env.tenantId;
    const db = this.firestoreService.firestore;
    const newKey = version.okey;
    const drawingRef = doc(db, `${DrawingCollection}/${drawingKey}`);
    const newRef = doc(db, `${DocumentCollection}/${newKey}`);

    await this.firestoreService.runTransactionWithRetry(`DrawingFileService.saveVersion(${drawingKey})`, async (tx) => {
      const drawingSnap = await tx.get(drawingRef);
      if (!drawingSnap.exists()) throw new Error(`DrawingFileService.saveVersion: drawing ${drawingKey} does not exist.`);
      const current = drawingSnap.data() as Partial<DrawingModel>;
      const pointedKey = current.documentKey ?? '';
      // R24: the authoritative check — another save may have landed since the pre-read
      if (isStaleDrawingBase(pointedKey, baseKey)) throw new Error(DRAWING_STALE_BASE);
      // the okey is the hash of a file that carries this drawing's key and the save time: never taken
      if ((await tx.get(newRef)).exists()) throw new Error(`DrawingFileService.saveVersion: version ${newKey} exists already.`);
      const pointedRef = pointedKey ? doc(db, `${DocumentCollection}/${pointedKey}`) : undefined;
      const pointedSnap = pointedRef ? await tx.get(pointedRef) : undefined;
      const pointed = pointedSnap?.exists() ? (pointedSnap.data() as Partial<DocumentModel>) : undefined;
      // link and archive only a version of THIS drawing: the pointer is writable by every editor, and must not
      // let a save archive (hide) an arbitrary document of the tenant
      const isOwnVersion = !!pointed && this.isVersionOf(pointed, tenantId, drawingKey);
      if (pointedKey && !isOwnVersion) {
        console.warn(`DrawingFileService.saveVersion(${drawingKey}): docs/${pointedKey} is not a version of this drawing — not linked, not archived.`);
      }
      const priorKey = isOwnVersion ? pointedKey : '';

      const data: Partial<DocumentModel> = { ...version, priorVersionKey: priorKey };
      delete data.okey;   // the document id, never stored
      tx.set(newRef, removeUndefinedFields(structuredClone(data)));
      tx.update(drawingRef, {
        documentKey: newKey,
        // the page may have been turned in the editor; the PDF export and the page sections read the size here
        width: size.width,
        height: size.height,
        versionCount: (current.versionCount ?? 0) + 1,
        updatedAt: savedAt,
        updatedBy: personKey,
      });
      if (pointedRef && pointed && isOwnVersion) {
        const archive = getDeletePatch(pointed.tenants, tenantId);
        if (Object.keys(archive).length > 0) tx.update(pointedRef, archive);
      }
    });
    return newKey;
  }

  private isVersionOf(document: Partial<DocumentModel>, tenantId: string, drawingKey: string): boolean {
    return document.type === DRAWING_DOCUMENT_TYPE && (document.fullPath ?? '').startsWith(drawingVersionPathPrefix(tenantId, drawingKey));
  }

  /** A version's native file: the strict path form of `isDrawingNativeVersionPath`, not just the prefix (R25). */
  private isNativeVersionOf(document: Partial<DocumentModel>, tenantId: string, drawingKey: string): boolean {
    return document.type === DRAWING_DOCUMENT_TYPE && isDrawingNativeVersionPath(document.fullPath ?? '', tenantId, drawingKey);
  }

  /**
   * R25: the `url` of a record is a separate, member-writable field. It is fetched only when it is the https download
   * URL of exactly `fullPath` in this app's own bucket — never another host, bucket or object.
   */
  private isStorageUrlOf(url: string, fullPath: string): boolean {
    const bucket = activeFirebaseApp().options.storageBucket;
    if (!bucket) return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && parsed.host === 'firebasestorage.googleapis.com' && !parsed.username && !parsed.password
        && parsed.pathname === `/v0/b/${bucket}/o/${encodeURIComponent(fullPath)}`;
    } catch {
      return false;
    }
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
  private async payloadOf(drawingKey: string, documentKey: string): Promise<string | undefined> {
    const known = this.payloads.get(documentKey);
    if (known !== undefined) return known;
    try {
      return drawingPayload(await this.loadVersion(drawingKey, documentKey));
    } catch {
      return undefined;
    }
  }

  /*-------------------------- PDF --------------------------------*/
  /**
   * Prints the current version of a drawing as PDF (A4, orientation from its aspect ratio) through the drawing mode of
   * `generateDocument` (spec 1.239 §9.3). Only the key is sent: the function reads the drawing, checks the caller's
   * rights and reads the stored SVG itself. `firebase/functions` is loaded only here.
   * @returns the short-lived URL of the PDF (an ephemeral file, valid for an hour)
   */
  public async exportPdf(drawingKey: string): Promise<string> {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const callable = httpsCallable<{ drawingKey: string; options: { storageMode: 'ephemeral' } }, { url: string }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'generateDocument');
    const { data } = await callable({ drawingKey, options: { storageMode: 'ephemeral' } });
    if (!data?.url) throw new Error(`DrawingFileService.exportPdf(${drawingKey}): no url returned.`);
    return data.url;
  }

  /*-------------------------- LOAD --------------------------------*/
  /**
   * Reads the native file of a version of this drawing and migrates it to the current format. Rejects when it cannot,
   * and when the record is not a version of this drawing (drawing type, file under this drawing's version prefix — the
   * check of the store's `versionFile`): the drawings folder is open to members, so a record could point anywhere (R14).
   */
  public async loadVersion(drawingKey: string, documentKey: string): Promise<DrawingDocument> {
    const version = await this.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, documentKey);
    if (!version?.url) throw new Error(`DrawingFileService.loadVersion: version ${documentKey} not found.`);
    if (!this.isNativeVersionOf(version, this.env.tenantId, drawingKey) || !this.isStorageUrlOf(version.url, version.fullPath)) {
      throw new Error(`DrawingFileService.loadVersion: ${documentKey} is not a version of drawing ${drawingKey}.`);
    }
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
