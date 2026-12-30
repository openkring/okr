import { DomSanitizer, SafeUrl } from '@angular/platform-browser';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { ToastController } from '@ionic/angular/lazy';
import { captureException } from '@sentry/angular';
import { saveAs } from 'file-saver';
import type { FirebaseStorage } from 'firebase/storage';

import { auditExport, DateFormat, type ExportAudit, getTodayStr, toStoragePath } from '@okr/shared-util-core';

import { error, showToast } from './alert.util';
import { recoverFromStaleChunk } from './chunk-load-error-handler';
import { clearSharedFiles, SHARED_FILES_DIR } from './offline-area-clear.util';
// import * as papa from 'papaparse'; // for csv conversions

/**
   * Generate a download URL (that can be used in a href tag).
   * @param stringifiedObj a stringified object
   * @param mimeType the mime type
   */
  export function generateDownloadURI(sanitizer: DomSanitizer, stringifiedObj: string, mimeType: string): SafeUrl {
    return sanitizer.bypassSecurityTrustUrl('data:' + mimeType + ';charset=UTF-8,' + encodeURIComponent(stringifiedObj));
  }

    /*---------------------------------------- CSV (Excel / Numbers / Google Sheets) -----------*/
    /**
 * Exports a 2D string array to a CSV file and downloads it.
 *
 * Semicolon-delimited with a leading UTF-8 BOM so it opens directly (double-click)
 * in Excel on de-CH/German locales, while Numbers and Google Sheets auto-detect the
 * delimiter. Cells are quoted per RFC 4180 (a field containing the delimiter, a
 * double-quote, or a line break is wrapped in quotes with internal quotes doubled).
 *
 * Replaces the former xlsx-based export — the `xlsx` (SheetJS) dependency was removed
 * because it carried two unfixable High advisories and was overkill for export-only use
 * (security report H-8). A Blob + saveAs download also works on mobile, unlike
 * `XLSX.writeFile`.
 *
 * @param data The data to export, as a 2D array of string cells.
 * @param fileName The output file name; any extension is normalized to `.csv`.
 * @param _sheetName Ignored; kept for signature compatibility with the old export.
 * @param audit What the export contains, for the activity audit (spec 1.228); rows default to the data rows.
 * @returns A promise that resolves when the download has been triggered (native app: when the share sheet is closed).
 */
    export async function exportCsv(
        data: string[][],
        fileName: string,
        // CSV has no sheets; ~14 callers still pass one, so the parameter stays.
        _sheetName?: string,
        audit?: ExportAudit): Promise<void> {
      if (!await saveBlob(toCsvBlob(data), toCsvFileName(fileName))) return;
      auditExport('csv', audit, Math.max(data.length - 1, 0));
    }

    /** The rows as a CSV file. The leading BOM (U+FEFF) makes Excel read it as UTF-8 (correct umlauts). */
    export function toCsvBlob(rows: string[][]): Blob {
      return new Blob([String.fromCharCode(0xfeff) + rowsToCsv(rows)], { type: 'text/csv;charset=utf-8' });
    }

    /**
     * Serialize rows to a CSV string (RFC 4180 quoting, CRLF line breaks). Pure —
     * no BOM, no I/O — so it is unit-testable; `exportCsv` adds the BOM and downloads.
     * @param data rows of string cells
     * @param delimiter field separator (default `;` — opens directly in de-CH Excel)
     */
    export function rowsToCsv(data: string[][], delimiter = ';'): string {
      const special = new RegExp(`["${delimiter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r\\n]`);
      const escapeCell = (value: string): string => {
        const cell = String(value ?? '');
        return special.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
      };
      return data.map((row) => row.map(escapeCell).join(delimiter)).join('\r\n');
    }

    /** Normalize any export file name (e.g. `members.xlsx`) to a `.csv` name. */
    export function toCsvFileName(fileName: string): string {
      return fileName.replace(/\.(xlsx?|csv)$/i, '') + '.csv';
    }

/*---------------------------------------- ZIPed TEXT  -----------------------------------*/
/**
 * Converts data into a zip file and downloads it on the client side.
 * - KML files as KMZ files (data:string from convertToKml)
 * @param data 
 * @param filename 
 * @returns 
 */
export async function downloadZipFile(data: string, filename: string, audit?: ExportAudit): Promise<void> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  zip.file(filename, data, { binary: true });
  
  // Generate the ZIP content as a blob
  const _zippedBlob = await zip.generateAsync({ type: 'blob' });
  if (!await saveBlob(_zippedBlob, filename + '.zip')) return;
  auditExport('zip', audit, 1);
}

/** One entry of a bulk download: a fetchable URL plus the name the file gets inside the archive. */
export interface ZipEntry {
  url: string;
  fileName: string;
}

/**
 * Fetch several already-fetchable files and save them as ONE zip.
 *
 * Used by the album's "alle Dateien herunterladen": a browser can only start one download per
 * user gesture, so N single downloads is not an option — the files are collected client-side.
 *
 * Everything is held in memory (JSZip has no streaming build), so this is deliberately capped:
 * a folder with hundreds of full-resolution photos would otherwise crash the tab, and on iOS
 * Safari well before that. The caller is expected to have told the user what it is downloading.
 *
 * Failures are per entry, not fatal: a file whose fetch is rejected (deleted from storage, CORS,
 * offline) is skipped and reported in the return value, so a single broken document does not cost
 * the user the other 99. Returns how many entries made it into the archive and which names failed.
 */
export async function downloadFilesAsZip(
  entries: ZipEntry[],
  zipName: string,
  maxEntries = 200,
  audit?: ExportAudit,
): Promise<{ zipped: number; failed: string[] }> {
  const failed: string[] = [];
  if (entries.length === 0) return { zipped: 0, failed };

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  // Two files of the same name in one folder are legal in Firestore but not in a zip — the
  // second would silently replace the first. Suffix duplicates instead of losing them.
  const usedNames = new Set<string>();

  for (const entry of entries.slice(0, maxEntries)) {
    try {
      const response = await fetch(entry.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      zip.file(uniqueName(entry.fileName, usedNames), await response.blob(), { binary: true });
    } catch {
      failed.push(entry.fileName);
    }
  }

  const zipped = entries.slice(0, maxEntries).length - failed.length;
  if (zipped > 0) {
    const isSaved = await saveBlob(await zip.generateAsync({ type: 'blob' }), zipName.endsWith('.zip') ? zipName : `${zipName}.zip`);
    if (isSaved) auditExport('zip', audit, zipped);
  }
  return { zipped, failed };
}

/** `photo.jpg` → `photo.jpg`, `photo (2).jpg`, `photo (3).jpg`, … within one archive. */
function uniqueName(fileName: string, used: Set<string>): string {
  if (!used.has(fileName)) {
    used.add(fileName);
    return fileName;
  }
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

    /*---------------------------------------- TEXT  -----------------------------------*/
export async function downloadTextFile(data: string, filename: string, audit?: ExportAudit): Promise<void> {
  const blob = new Blob([data], { type: 'text/plain;charset=utf-8' });
  if (!await saveBlob(blob, filename)) return;
  auditExport('txt', audit, data.length === 0 ? 0 : data.split('\n').length);
}

    /*---------------------------------------- JSON  -----------------------------------*/
    /*
    export function exportJson(platform: Platform, toastController: ToastController, data: string[], fileName: string) {
      download(platform, toastController, data, fileName, 'text/json');
    }
    */

    /*---------------------------------------- CSV  -----------------------------------*/
    /*
    export function exportCsv(data: any[], fileName: string, fields: string[]) {
      const _config = {
        quotes: false,
        quoteChar: '"',
        escapeChar: '"',
        delimiter: ',',
        header: false,
        newline: '\r\n'
      };
        const _csv = papa.unparse({
        fields: fields,
        data: data
      }, _config); */
  //    download(_csv, fileName, 'text/csv');

  /*---------------------------------------- general helpers  -----------------------------------*/
  /*
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export async function download(platform: Platform, toastController: ToastController, data: any, targetDirectory: string, fileName: string, mimeType: string) {
    try {
      const _blob: Blob = new Blob([data], {type: mimeType});
      if (platform.is('mobile')) {
        if (!targetDirectory) die('download.util/download: targetDirectory is mandatory');
        const _dentry = await file.resolveDirectoryUrl(targetDirectory);
        const _url: string = _dentry.nativeURL || '';
        await file.writeFile(_url, fileName, _blob, {replace: true});
        log(`download.util/download: wrote ${fileName} in ${_url}`);
       } else {
        error(toastController, `download.util/download: ERROR: wrong platform: ${platform.platforms}`);
      }
    } catch (ex) {
      error(toastController, `download.util/download failed: ${JSON.stringify(ex)}`);
    }
  }
  */

        /*
        https://stackoverflow.com/questions/61892608/how-to-download-file-from-url-in-ionic-5-without-using-filetransfer
// import { HTTP } from '@ionic-native/http/ngx';
// import { File } from '@ionic-native/file/ngx';
export function downloadFileAndStore(file: File) {
  const filePath = file.dataDirectory + fileName; 
        // for iOS use file.documentsDirectory
        
        nativeHTTP.downloadFile('your-url', {}, {}, filePath).then(response => {
           // prints 200
           console.log('success block...', response);
        }).catch(err => {
            // prints 403
            console.log('error block ... ', err.status);
            // prints Permission denied
            console.log('error block ... ', err.error);
        })
     }
  }
  */

/**
 * Downloads a file to the browser by opening the download URL in a new window or tab.
 * The native in-app browser only shows `http(s)` urls: pass a `blob:` url to `downloadFile`
 * instead and resolve a bare storage path first. A failed open tells the user and is reported
 * to Sentry, it never rejects. Do not await anything before Browser.open: on iOS Safari it has
 * to stay inside the tap's user gesture.
 * @param toastController shows the error if the file cannot be opened.
 * @param downloadUrl The URL to download the file from.
 * @returns A promise that resolves when the download starts.
 */
  export async function downloadToBrowser(toastController: ToastController, downloadUrl?: string): Promise<void> {
    if (!downloadUrl) return;
    try {
      await Browser.open({ url: downloadUrl });
    } catch (ex) {
      // Browser.open lazy-imports its web implementation; an app left open across a deploy asks
      // for a chunk that no longer exists. Reload into the current build instead of a dead toast
      // that every further tap repeats (SCS-KX, SCS-KW).
      if (recoverFromStaleChunk(ex)) return;
      // only the scheme: a download url can carry an access token
      const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(downloadUrl)?.[0] ?? 'none';
      captureException(ex, { tags: { download: 'browser-open-failed' }, extra: { scheme } });
      await showToast(toastController, '@shared/ui.download.openFailed');
    }
  }

/**
 * Platform-aware download of an already-fetchable resource (a `blob:` URL or an
 * authenticated `http(s)` URL whose auth is already baked in — e.g. a Matrix media
 * blob URL produced by `MatrixChatService.resolveMediaUrl`).
 *
 * Do NOT pass an `mxc://` URI or an unauthenticated homeserver download URL here —
 * those cannot be fetched (`mxc://` is not an HTTP scheme, and Synapse authenticated
 * media requires a bearer header the browser won't add). Resolve them to a blob URL first.
 *
 * Branches by runtime:
 * - Native (iOS/Android Capacitor app): write the bytes to the Cache directory and
 *   present the OS share sheet (open / save to Files / AirDrop / …) via `@capacitor/share`.
 * - Mobile web (iOS Safari 15+, Android Chrome): use the Web Share API
 *   (`navigator.share({ files })`) for a real share sheet. This is essential on iOS
 *   Safari, which does NOT honor the `<a download>` attribute for `blob:` URLs — the
 *   `saveAs` fallback there would open the file inline and lose the filename.
 * - Desktop browsers: fetch into a Blob and save via `file-saver` (`saveAs`), so the
 *   file lands with the correct name instead of opening in a tab.
 *
 * @param fetchableUrl a `blob:` or already-authenticated `http(s)` URL.
 * @param fileName     the file name to save as (e.g. the Matrix message `body`).
 * @returns false when there was nothing to download or the web share sheet was closed without sharing, otherwise true once
 *          the download/share has been triggered. The native share sheet rejects when it is closed.
 */
  export async function downloadFile(fetchableUrl?: string, fileName?: string): Promise<boolean> {
    if (!fetchableUrl) return false;
    const name = fileName?.trim() || 'download';
    const response = await fetch(fetchableUrl);
    if (!response.ok) throw new Error(`downloadFile: fetch failed (${response.status})`);
    const blob = await response.blob();

    // Native Capacitor app → write to cache + native share sheet.
    if (Capacitor.isNativePlatform()) {
      await shareNatively(blob, name);
      return true;
    }

    // Mobile web (PWA / browser tab) → Web Share API with the actual file, when supported.
    // Critical for iOS Safari, where `saveAs` opens the blob inline instead of downloading.
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    const nav = navigator as Navigator & { canShare?: (data?: ShareData) => boolean };
    if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: name });
        return true;
      } catch (error) {
        // User cancelled the share sheet — don't fall through to a surprise download.
        if (error instanceof DOMException && error.name === 'AbortError') return false;
        // Any other share failure → fall back to saveAs below.
      }
    }

    // Desktop browsers (and mobile web without file-share support) → file-saver.
    saveAs(blob, name);
    return true;
  }

/**
 * True where a file is saved through the share sheet (native app, phone, tablet). iOS only opens it from a fresh tap,
 * so after a longer preparation the user has to tap once more; a computer can start the download by itself.
 */
  export function needsFreshTap(): boolean {
    return Capacitor.isNativePlatform() || matchMedia('(pointer: coarse)').matches;
  }

/**
 * Save a file that was built in the browser and report the export (spec 1.228).
 * On a computer it goes straight to disk: desktop Safari and Chrome can share files too, and `downloadFile` would open
 * their share sheet instead of downloading.
 * @param kind the format for the activity audit, e.g. `json`
 * @returns false when the share sheet was closed without sharing: nothing was exported, so nothing is reported
 */
  export async function saveExportFile(blob: Blob, fileName: string, kind: string, audit: Required<ExportAudit>): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      if (!await saveBlob(blob, fileName)) return false;
    } else if (needsFreshTap()) {
      const url = URL.createObjectURL(blob);
      try {
        if (!await downloadFile(url, fileName)) return false;
      } finally {
        URL.revokeObjectURL(url);
      }
    } else {
      saveAs(blob, fileName);
    }
    auditExport(kind, audit, audit.rows);
    return true;
  }

/**
 * Save an already-fetchable resource (a `blob:` or already-authenticated `http(s)` URL)
 * straight to disk via `file-saver`, bypassing the web share sheet (the native app has no other way than its share sheet). Use this for an explicit
 * "download" action on web; use `downloadFile` when you want the share sheet on
 * native/mobile. On iOS Safari `saveAs` for a `blob:` is unreliable (may open inline) —
 * prefer `downloadFile`'s Web Share API path there.
 *
 * @param fetchableUrl a `blob:` or already-authenticated `http(s)` URL.
 * @param fileName     the file name to save as.
 */
  export async function saveFile(fetchableUrl?: string, fileName?: string): Promise<void> {
    if (!fetchableUrl) return;
    const name = fileName?.trim() || 'download';
    const response = await fetch(fetchableUrl);
    if (!response.ok) throw new Error(`saveFile: fetch failed (${response.status})`);
    await saveBlob(await response.blob(), name);
  }

/**
 * Save a file built in the app: the share sheet in the native app, straight to disk everywhere else.
 * The native web view ignores `<a download>`, so `saveAs` does nothing there and reports no error. This also holds for
 * the iOS app on a Mac.
 * @returns false when the native share sheet was closed without sharing (iOS only, Android cannot tell)
 */
  export async function saveBlob(blob: Blob, fileName: string): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) {
      saveAs(blob, fileName);
      return true;
    }
    try {
      await shareNatively(blob, fileName);
      return true;
    } catch (ex) {
      // Closing the share sheet rejects with exactly this message: the normal way to leave it. Android also sends it
      // when a target was picked that never left the app, so there it counts as handed over (and is audited).
      if ((ex instanceof Error ? ex.message : String(ex)) === 'Share canceled') {
        if (Capacitor.getPlatform() === 'android') return true;
        await clearSharedFiles(); // nobody reads the file
        return false;
      }
      throw ex;
    }
  }

/** Save a finished CSV text (separator and header are the caller's) and report the export. False when the share sheet was closed. */
  export async function downloadCsvText(csv: string, fileName: string, audit?: ExportAudit): Promise<boolean> {
    if (!await saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), fileName)) return false;
    auditExport('csv', audit, Math.max(csv.split('\n').length - 1, 0));
    return true;
  }

/**
 * Save a file that lies behind a signed Storage url under its own name.
 *
 * NOT `window.open(url)`: the url usually arrives several awaits after the tap, so the browser no longer counts the
 * call as a user gesture and blocks the new tab without a word. `<a download>` on the url itself does not work either:
 * browsers ignore it for another origin. The bucket allows cross-origin GET (`cors.json`) and every app's CSP lists
 * `https://*.googleapis.com` under `connect-src`.
 * @param audit reported as an export when given; leave it out when the server already audits the export
 * @returns false when the file could not be fetched or saved: the caller can still open the url. A closed share sheet is true.
 */
  export async function downloadFromUrl(url: string, fileName: string, audit?: ExportAudit): Promise<boolean> {
    try {
      const response = await fetch(url);
      if (!response.ok) return false;
      const blob = await response.blob();
      if (await saveBlob(blob, fileName) && audit) {
        auditExport(blob.type.includes('csv') ? 'csv' : blob.type.includes('pdf') ? 'pdf' : 'file', audit, 0);
      }
      return true;
    } catch {
      return false;
    }
  }

/** A receiving app has read the file long before; until then it must stay. */
const SHARED_FILES_TTL_MS = 60_000;
let sharedFilesTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * One safe path segment: a name can come from another user (a chat attachment), so it must not leave its folder.
 * `%` goes too, as the native layer may decode `%2F`. The end is kept when it is too long: it holds the extension.
 */
  export function toSafeFileName(fileName: string): string {
    // eslint-disable-next-line no-control-regex
    return fileName.replace(/[\\/:%\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(-150) || 'download';
  }

/** Write the file to the app's cache and open the native share sheet with it. Rejects when the sheet is closed. */
  async function shareNatively(blob: Blob, fileName: string): Promise<void> {
    const data = await blobToBase64(blob);
    clearTimeout(sharedFilesTimer);
    await clearSharedFiles();
    const written = await Filesystem.writeFile({
      path: `${SHARED_FILES_DIR}/${toSafeFileName(fileName)}`, data, directory: Directory.Cache, recursive: true,
    });
    try {
      await Share.share({ url: written.uri, title: fileName });
    } finally {
      sharedFilesTimer = setTimeout(() => void clearSharedFiles(), SHARED_FILES_TTL_MS);
    }
  }

/**
 * Read a Blob as a base64 string (without the `data:...;base64,` prefix),
 * suitable for `Filesystem.writeFile`.
 */
  function blobToBase64(blob: Blob): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => {
        const result = reader.result as string;
        resolve(result.substring(result.indexOf(',') + 1));
      };
      reader.readAsDataURL(blob);
    });
  }

 
  /**
 * Returns the download URL of a file in Firebase Storage.
 * The reference may be a storage path, a gs:// or firebasestorage URL, or an imgix URL (mapped back
 * to its storage path) — any other URL would make ref() throw storage/invalid-url.
 * @param toastController The ToastController to use for error messages.
 * @param storage the FirebaseStorage instance (inject(STORAGE) in the caller's injection context)
 * @param path The storage path or URL of the file.
 * @param imgixBaseUrl the tenant's imgix base url, to recognise imgix URLs on a custom domain
 * @returns A promise that resolves with the download URL, or an empty string if there was an error.
 */
  export async function downloadFileFromStorage(toastController: ToastController, storage: FirebaseStorage, path: string, imgixBaseUrl?: string): Promise<string> {
    try {
      const { getDownloadURL, ref } = await import('firebase/storage');
      const storagePath = toStoragePath(path, imgixBaseUrl);
      if (!storagePath) throw new Error('not a storage path');
      return await getDownloadURL(ref(storage, storagePath));
    }
    catch(ex) {
      error(toastController, 'download.util/downloadFileFromStorage(' + path + ') -> ERROR: ' + JSON.stringify(ex));  
      return '';
    }
  }

  /**
   * Deletes a file from Firebase Storage. Accepts the same references as downloadFileFromStorage.
   */
  export async function deleteFileFromStorage(toastController: ToastController, storage: FirebaseStorage, path: string, imgixBaseUrl?: string): Promise<void> {
    try {
      const { deleteObject, ref } = await import('firebase/storage');
      const storagePath = toStoragePath(path, imgixBaseUrl);
      if (!storagePath) throw new Error('not a storage path');
      await deleteObject(ref(storage, storagePath));
      showToast(toastController, '@content/document/data-access.delete.conf');
    }
    catch(ex) {
      error(toastController, 'download.util/deleteFileFromStorage(' + path + ') -> ERROR: ' + JSON.stringify(ex));
    }
  }

  /**
   * Returns a file name in the following format: YYYYMMDD<fileName>_<random4>.<extension>.
   * Example:   20240117scsSrv_1234.xlsx
   * @param fileName 
   * @param extension 
   * @returns a string with the formatted filename
   */
  export function getExportFileName(fileName: string, extension: string): string {
    return getTodayStr(DateFormat.StoreDate) +  fileName + '.' + extension;
  }

