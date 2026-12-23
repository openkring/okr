import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { Capacitor } from "@capacitor/core";
import { FilePicker, PickedFile } from "@capawesome/capacitor-file-picker";
import { firstValueFrom } from "rxjs";

import { attestAppCheck, ENV, getBkStorage, isAttested, StorageBucket, uploadToFirebaseStorage } from "@okr/shared-config";
import { DocumentModel, DocumentModelName, IMAGE_STYLE_SHAPE, UserModel } from "@okr/shared-models";
import { UPLOAD_PRESENTER, UploadEntry } from "@okr/shared-util-angular";
import { extractCredit, getImgixJsonUrl, ImageCreditMetaData, isPickerCancellation, sanitizeFileName, warn, withResolvedMimeType } from "@okr/shared-util-core";
import { buildDocumentModel } from "@okr/content-document-util";
import { DocumentService } from "@okr/content-document-data-access";
import { DEFAULT_MIMETYPES } from "@okr/shared-constants";

@Injectable({
    providedIn: 'root'
})
export class UploadService {
  private readonly presenter = inject(UPLOAD_PRESENTER);
  private readonly documentService = inject(DocumentService);
  private readonly httpClient = inject(HttpClient);
  private readonly env = inject(ENV);

  /**
   * Reads the attribution (photographer / agency / copyright) embedded in an image file.
   *
   * The metadata is read back through imgix (`fm=json`) rather than parsed in the browser, which
   * keeps this dependency-free and reuses the CDN that already serves the file. Two consequences
   * worth knowing:
   * - the file must already be in storage, so this can only run *after* an upload completes. The
   *   `fm=json` request itself triggers imgix's origin fetch, so a cold file simply answers slower.
   * - most images carry no attribution at all (phone cameras write none), so '' is the normal
   *   result. A failed lookup is likewise reported as '' — attribution is a nice-to-have and must
   *   never break an upload.
   *
   * @param storagePath the storage path of the image, e.g. 'tenant/scs/section/123/photo.jpg'
   * @returns the attribution found in the file's IPTC/EXIF metadata, or '' when there is none
   */
  public async readImageCredit(storagePath: string): Promise<string> {
    if (!storagePath) return '';
    try {
      const url = getImgixJsonUrl(storagePath, this.env.services.imgixBaseUrl);
      const data = await firstValueFrom(this.httpClient.get<ImageCreditMetaData>(url));
      return extractCredit(data);
    } catch (ex) {
      warn(`UploadService.readImageCredit -> failed to read metadata of ${storagePath}: ${ex}`);
      return '';
    }
  }

  /**
   * Upload a file into Firestorage and return the download URL.
   * @param file the file to upload
   * @param fullPath the full path where the file should be uploaded, e.g. 'orgs/1234/images/profile.jpg'
   * @param title the title of the upload task, e.g. 'Upload Profile Image'
   * @param bucket 'private' uploads to the private bucket; the result is then the path, not a URL
   * @returns the download URL of the uploaded image
   */
  public async uploadFile(file: File, fullPath: string, title: string, bucket: StorageBucket = 'default'): Promise<string | undefined> {
    const urls = await this.uploadFiles([{ file, fullPath, bucket }], title);
    return urls?.[0];
  }

  /**
   * Upload multiple files into Firebase Storage and return their download URLs.
   * @param uploads array of { file, fullPath } pairs
   * @param title the title of the upload modal
   * @returns array of download URLs (undefined entries for failed uploads)
   */
  public async uploadFiles(uploads: UploadEntry[], title: string): Promise<(string | undefined)[] | undefined> {
    await this.attestBeforeUpload();
    // a HEIC photo picked in Chrome/Firefox has no type; Storage would store it without contentType
    const typedUploads = uploads.map(u => ({ ...u, file: withResolvedMimeType(u.file) }));
    return this.presenter.runUploads(typedUploads, title);
  }

  /**
   * Upload files into the DEFAULT bucket without the upload modal — for saves the user did not start
   * as an upload (e.g. a drawing version). Same App Check refresh and `uploadedBy` metadata as
   * {@link uploadFiles}. Rejects with the first failure, but only once every upload has settled; files already uploaded are left for the caller
   * to remove (see {@link deleteFilesQuietly}).
   * @returns the download URLs, in the order of `uploads`
   */
  public async uploadFilesQuietly(uploads: { file: File; fullPath: string }[]): Promise<string[]> {
    await this.attestBeforeUpload();
    // allSettled, not all: reject only once EVERY upload has finished, so a caller's cleanup cannot run
    // while another file is still being written (and would be left behind)
    const { getDownloadURL } = await import('firebase/storage');
    const results = await Promise.allSettled(uploads.map(async (u) => {
      const { task } = await uploadToFirebaseStorage(u.fullPath, withResolvedMimeType(u.file));
      const snapshot = await task;
      return getDownloadURL(snapshot.ref);
    }));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
    return results.map((r) => (r as PromiseFulfilledResult<string>).value);
  }

  /**
   * Whether a file exists in the DEFAULT bucket (a metadata read, no download). Never rejects: «not found» and
   * any other failure both answer false — the caller then uploads, and the storage rules decide.
   */
  public async fileExistsQuietly(fullPath: string): Promise<boolean> {
    try {
      const { getMetadata, ref } = await import('firebase/storage');
      await getMetadata(ref(await getBkStorage(), fullPath));
      return true;
    } catch (ex) {
      if ((ex as { code?: string })?.code !== 'storage/object-not-found') {
        warn(`UploadService.fileExistsQuietly -> could not check ${fullPath}: ${ex}`);
      }
      return false;
    }
  }

  /**
   * Best-effort removal of files in the DEFAULT bucket (cleanup after a failed save). A file that is
   * missing or cannot be deleted is skipped with a warning; never rejects.
   */
  public async deleteFilesQuietly(fullPaths: string[]): Promise<void> {
    let sdk: typeof import('firebase/storage');
    let storage: Awaited<ReturnType<typeof getBkStorage>>;
    try {
      // loaded once, before the parallel deletes (the SDK is not in the boot bundle)
      sdk = await import('firebase/storage');
      storage = await getBkStorage();
    } catch (ex) {
      warn(`UploadService.deleteFilesQuietly -> could not load Storage, ${fullPaths.length} file(s) left: ${ex}`);
      return;
    }
    const { deleteObject, ref } = sdk;
    await Promise.all(fullPaths.map(async (path) => {
      try {
        await deleteObject(ref(storage, path));
      } catch (ex) {
        warn(`UploadService.deleteFilesQuietly -> could not delete ${path}: ${ex}`);
      }
    }));
  }

  /**
   * Refresh the App Check token before a Storage upload.
   *
   * App Check is ENFORCED on Storage, and its token is kept alive by a TIMER. A backgrounded
   * WebKit view does not get timers — the same fact `FirestoreService` documents at length for
   * listeners — so an app that has been suspended wakes holding an expired token.
   *
   * Firestore reads and writes already recover from that on their own (a forced re-attestation
   * plus a retry on `permission-denied`), and so do `SessionService` and `ActivityService`.
   * The Storage upload path was the ONE write path in the app with no equivalent: it went
   * straight to `uploadBytesResumable` with whatever token happened to be cached, got
   * `storage/unauthorized` back, and — because the failure was silent (see
   * `UploadTaskModal.report`) — dropped the file without a word.
   *
   * That gap is why this reproduces on iPhone and essentially nowhere else. iOS freezes a
   * home-screen PWA hard, and the picture the user wants to upload is exactly the thing that
   * makes them return to a long-suspended app. Everything else on screen still works, because
   * everything else self-heals; only the upload does not.
   *
   * A forced refresh, not the cached token: the cached one is precisely the token the backend
   * is about to reject. Failure is deliberately NOT fatal — App Check can be unregistered (dev
   * builds) or unreachable, and refusing to upload in those cases would turn a degraded
   * attestation into a broken feature. We attest, then upload and let the rules decide.
   */
  private async attestBeforeUpload(): Promise<void> {
    const outcome = await attestAppCheck(undefined, true);
    if (!isAttested(outcome)) {
      warn(`UploadService.uploadFiles: App Check not attested (${outcome}) — uploading anyway`);
    }
  }

  /**
   * Shows a file dialog and lets the user choose a file from the local file system.
   * @param mimeTypes a list of mime types to filter the file dialog (e.g. ['image/png', 'image/jpg', 'application/pdf'])
   * @returns the selected file or undefined if the file dialog was cancelled
   */
  // Safari requires the file dialog to be opened synchronously within the user
  // gesture call stack. Using async/await here would introduce a microtask
  // boundary that consumes Safari's transient user activation before input.click().
  public pickFile(mimeTypes: string[]): Promise<File | undefined> {
    if (!Capacitor.isNativePlatform()) {
      return this.pickFilesNative(mimeTypes, false).then(files => files[0]);
    }
    return this.pickFilesPlugin(mimeTypes, 1).then(files => files[0]);
  }

  /**
   * Open a file picker allowing multiple file selection and return the selected files.
   * @param mimeTypes a list of mime types to filter the file dialog
   * @returns the selected files (empty array if cancelled or no blobs available)
   */
  // See pickFile — no async keyword for Safari user activation reasons.
  public pickMultipleFiles(mimeTypes: string[]): Promise<File[]> {
    if (!Capacitor.isNativePlatform()) {
      return this.pickFilesNative(mimeTypes, true);
    }
    return this.pickFilesPlugin(mimeTypes);
  }

  /**
   * The picker of the iOS and Android apps. The plugin fills `blob` on the web only; in the apps a
   * picked file is a `webPath` that the web view loads.
   * A failed load rejects: dropping the file silently is what made choosing a file do nothing.
   * @param limit the maximum number of files, 0 = no limit
   */
  private async pickFilesPlugin(mimeTypes: string[], limit = 0): Promise<File[]> {
    let picked: PickedFile[];
    try {
      picked = (await FilePicker.pickFiles({ types: mimeTypes, limit })).files;
    } catch (ex) {
      // cancelling the picker rejects in the apps («pickFiles canceled.») — normal control flow, not an error
      if (isPickerCancellation(ex)) return [];
      throw ex;
    }
    return Promise.all(picked.map(f => this.loadPickedFile(f)));
  }

  private async loadPickedFile(picked: PickedFile): Promise<File> {
    const blob = picked.blob ?? await this.loadWebPath(picked);
    return new File([blob], picked.name, { type: picked.mimeType });
  }

  private async loadWebPath(picked: PickedFile): Promise<Blob> {
    if (!picked.webPath) throw new Error('UploadService.loadWebPath: the picked file has neither blob nor webPath');
    const response = await fetch(picked.webPath);
    if (!response.ok) throw new Error(`UploadService.loadWebPath: the picked file could not be read (${response.status})`);
    return response.blob();
  }

  // input.click() is intentionally outside the Promise constructor so it runs in
  // the direct synchronous call stack of the user gesture, not inside a callback.
  private pickFilesNative(mimeTypes: string[], multiple: boolean): Promise<File[]> {
    const input = document.createElement('input');
    input.type = 'file';
    // A browser that cannot decode HEIC reports an empty type and greys the file out unless the bare
    // extension is accepted too (see DEFAULT_ACCEPT_ATTRIBUTE); the native FilePicker takes mime types only.
    const extensions = [['image/heic', '.heic'], ['image/heif', '.heif']]
      .filter(([mime, ext]) => mimeTypes.includes(mime) && !mimeTypes.includes(ext)).map(([, ext]) => ext);
    input.accept = [...mimeTypes, ...extensions].join(',');
    input.multiple = multiple;
    input.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;overflow:hidden;opacity:0;';
    document.body.appendChild(input);
    const promise = new Promise<File[]>((resolve) => {
      input.addEventListener('change', () => {
        resolve(Array.from(input.files ?? []));
        document.body.removeChild(input);
      }, { once: true });
      input.addEventListener('cancel', () => {
        resolve([]);
        document.body.removeChild(input);
      }, { once: true });
    });
    input.click();
    return promise;
  }

  /**
   * Add a new document:
   * 1) Let's the user pick a document from the local file system
   * 2) upload the file into Firestorage in tenant/[tenantId]/document/[hash]
   * 3) generates an initial document object in the database with attributes derived from the file
   * 4) return the an initial document model (including the hash as okey and the download URL)
   * The idea is that the calling function then navigates to the document details page so that the user can add additional metadata.
   * @param mimeTypes 
   * @param storagePath 
   * @param title 
   */
  public async uploadAndCreateDocument(tenantId: string, mimeTypes = DEFAULT_MIMETYPES, storagePath?: string, modalTitle?: string): Promise<DocumentModel | undefined> {
    const file = await this.pickFile(mimeTypes);
    if (!file) return undefined;

    const path = storagePath ?? `tenant/${tenantId}/${DocumentModelName}`;
    const title = modalTitle ?? `Uploading ${file.name}`;
    const downloadUrl = await this.uploadFile(file, `${path}/${sanitizeFileName(file.name)}`, title);
    if (!downloadUrl) return undefined;

    return buildDocumentModel(file, tenantId, `${path}/${sanitizeFileName(file.name)}`, downloadUrl);
  }

  /**
   * Build a DocumentModel from a just-uploaded file and persist it to Firestore.
   * @param file the uploaded file
   * @param tenantId the tenant the document belongs to
   * @param storagePath the full storage path of the uploaded file
   * @param downloadUrl the download URL returned by Firebase Storage
   * @param currentUser optional author
   * @returns the Firestore document key of the created document
   */
  public async createAndSaveDocument(file: File, tenantId: string, storagePath: string, downloadUrl: string, currentUser?: UserModel): Promise<string | undefined> {
    const document = await buildDocumentModel(file, tenantId, storagePath, downloadUrl, currentUser);
    return this.documentService.create(document, currentUser);
  }

  public async showZoomedImage(url: string, title = 'Zoom', style = IMAGE_STYLE_SHAPE, altText = '', cssClass = 'modal-fixed-height'): Promise<void> {
    await this.presenter.showZoomedImage(url, title, style, altText, cssClass);     
  }
}