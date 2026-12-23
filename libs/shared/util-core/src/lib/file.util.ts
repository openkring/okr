import { extensionToMimeType, mimeTypeToExtension } from './mime-types';
import { die } from './log.util';

/*------------------------ file pathes -----------------------*/
/**
 * Terminology:
 * 
 * fullPath = path/to/a/filename.txt (can be relative or absolute, ie starting with /)
 * (file)name = baseName.txt                  fileName(fullPath), baseName + . + extension
 * dir = path/to/a                            dirname(fullPath)
 * baseName = baseName                        baseName(fullPath) = fileName without extension
 * extension = txt                            fileExtension(fullPath)
 */

/**
 * Extracts the fileName from a full file path, i.e. stripping its directory.
 * e.g. path/to/a/filename.txt -> baseName.ext
 * @param fullPath dir{/dir}/baseName.ext
 * @param dirSep the separator character, default is / on unix
 * @returns fileName = baseName.ext
 */
export function fileName(fullPath: string, dirSep = '/'): string {
    return fullPath.substring(fullPath.lastIndexOf(dirSep) + 1);
}
  
/**
 * Makes a user-supplied file name safe to use in a storage path and in a URL.
 * Umlauts and accents are folded to ASCII (Bildschirmfoto Grün.jpg -> Bildschirmfoto-Grun.jpg),
 * everything else outside [A-Za-z0-9._-] becomes a dash, repeats are collapsed.
 * Spaces are the ones that actually bite: a literal space in an image url breaks srcset parsing
 * in the browser, so the image never loads (see getImgixUrl, which encodes on the read side).
 * @param name the raw file name (no directories)
 * @returns the sanitized file name, never empty
 */
export function sanitizeFileName(name: string): string {
  const ascii = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const safe = ascii.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '');
  return safe.length > 0 ? safe : 'file';
}

/**
 * Inserts a suffix before the extension, so a second file of the same name gets its own path
 * without losing the name the member recognises it by.
 * e.g. suffixFileName('IMG_0042.mov', 'a7f3') -> 'IMG_0042-a7f3.mov'
 *
 * Why this exists: iPhone file names collide for real. Two members uploading their own
 * `IMG_0042.mov` into the same album folder would otherwise write the same storage path — the
 * second upload overwrites the first one's bytes, while both `docs` documents keep pointing at
 * that one path. The transcoder then looks the path up with `where('fullPath','==',…).limit(1)`
 * and gets whichever of the two Firestore happens to return: one clip is never transcoded, and
 * the other's tile shows a poster with a different video underneath it.
 *
 * The suffix goes before the extension on purpose — appending it at the end would produce
 * `IMG_0042.mov-a7f3`, which no longer reads as a video to a human, to `resolveMimeType`, or to
 * the extension gate in storage.rules.
 * @param name the file name (no directories), ideally already sanitized
 * @param suffix the discriminator; an empty suffix returns the name unchanged
 * @returns the name with the suffix inserted before its extension
 */
export function suffixFileName(name: string, suffix: string): string {
  if (!suffix) return name;
  const dot = name.lastIndexOf('.');
  // dot === -1: no extension. dot === 0: a dotfile ('.env'), where the dot starts the NAME and
  // splitting there would yield '-a7f3.env' — in both cases the suffix belongs at the end.
  if (dot <= 0) return `${name}-${suffix}`;
  return `${name.slice(0, dot)}-${suffix}${name.slice(dot)}`;
}

/**
 * Strips the fileName off a fullPath.
 * e.g. path/to/a/filename.txt -> path/to/a
 * Will not work on Urls (because of / in queries).
 * See: https://stackoverflow.com/questions/2187256/js-most-optimized-way-to-remove-a-filename-from-a-path-in-a-string
 * @param fullPath dir{/dir}/baseName.ext
 * @param dirSep the separator character between dirs, default is / on unix
 */
export function dirName(fullPath: string, dirSep = '/'): string {
  // simple check on the most common url protocols
  if (fullPath.startsWith('http') || fullPath.startsWith('ftp')) die('file.util: dirName can not be applied on urls');
  return fullPath.substring(0, fullPath.lastIndexOf(dirSep));
}

/**
 * Returns the blank baseName without its dir(s) and extension.
 * e.g. /a/b/c/baseName.txt -> fileName
 * @param fullPath the baseName of the fileName
 */
export function baseName(fullPath: string, fileSep = '.', dirSep = '/'): string {
  const fn = fileName(fullPath, dirSep);
  return fn.substring(0, fn.lastIndexOf(fileSep));
}

/**
 * Returns the extension of a full path name.
 * e.g. /a/b/c/filename.txt -> txt
 * @param fullPath the full path name (e.g. /a/b/c/filename.txt)
 * @returns the file extension (e.g. txt)
 */
export function fileExtension(fullPath: string, fileSep = '.'): string {
    return fullPath.substring(fullPath.lastIndexOf(fileSep) + 1)
}

/**
 * Return the svg logo of a file
 * @param fullPath the full path name (e.g. /a/b/c/filename.txt)
 * @returns the svg icon name of the logo
 */
export function fileLogo(fullPath: string): string {
  const ext = fileExtension(fullPath);
  const logoName = reduceLogoName(ext);
  return `assets/filetypes/${logoName}.svg`;
}

export function reduceLogoName(ext: string): string {
  switch(ext) {
    case 'pdf': return 'pdf';
    case 'csv': return 'csf';
    case 'xls': 
    case 'xltx':
    case 'xlt':
    case 'xlsx': return 'xls';
    case 'pages': return 'pages';
    case 'key': return 'key';
    case 'numbers': return 'numbers';
    case 'jpg': 
    case 'jpeg':
    case 'png':
    case 'gif':
    case 'tif': return 'image';
    case 'html': return 'html';
    case 'md':
    case 'txt': return 'txt';
    case 'doc': 
    case 'dot':
    case 'dotx':
    case 'docx': return 'doc';
    case 'mov':
    case 'mp4':
    case 'mpg': return 'video';
    case 'zip': return 'zip';
    case 'php':
    case 'scss':
    case 'css':
    case 'ts':
    case 'go':
    case 'java':
    case 'js':
    case 'py':
    case 'json': return 'code';
    case 'pptx':
    case 'ppt': return 'ppt';
    default: return 'file';
  }
}

export const FileSizeUnits = [
    'bytes',
    'KB',
    'MB',
    'GB',
    'TB',
    'PB'
];

/*
 * Convert bytes into largest possible unit.
 * Takes a precision argument that defaults to 2.
 * Usage:
 *   bytes | fileSize:precision
 * Example:
 *   {{ 1024 |  fileSize}}
 *   formats to: 1 KB
*/
export function fileSizeUnit(bytes = 0, precision = 2): string {
    if (isNaN(parseFloat(String(bytes))) || !isFinite(bytes)) return '?';
    let unit = 0;
    while (bytes >= 1024) {
        bytes /= 1024;
        unit++;
    }
    return bytes.toFixed(+ precision) + ' ' + FileSizeUnits[unit];
}

export function getMimeType(pathOrExtension: string): string {
  return extensionToMimeType(pathOrExtension) ?? '';
}

/**
 * The mime type of a picked file, falling back to the file name's extension.
 *
 * `File.type` is whatever the browser knows: Safari reports 'image/heic' for an iPhone photo,
 * Chrome/Firefox report '' because they cannot decode HEIC. An empty mime type would classify
 * the file as a generic document (album visibility, icons, imgix params), so we resolve it from
 * the extension instead — the very same lookup imgix does on the file itself.
 * @param fileName the file name (or full path) including the extension
 * @param declaredMimeType the mime type the browser reported, if any
 * @returns the declared mime type, or the one derived from the extension, or ''
 */
export function resolveMimeType(fileName: string, declaredMimeType: string | undefined): string {
  return declaredMimeType && declaredMimeType.length > 0 ? declaredMimeType : getMimeType(fileName);
}

/**
 * The file with its type resolved by {@link resolveMimeType}, for an upload: Storage stores
 * `File.type` as the object's contentType, and a HEIC photo picked in Chrome/Firefox has none —
 * the OCR pipeline then hands Gemini `application/octet-stream` and cannot read it (spec 1.91).
 * Returns the same instance when the browser knew the type or the extension is unknown.
 */
export function withResolvedMimeType(file: File): File {
  if (file.type) return file;
  const type = resolveMimeType(file.name, file.type);
  return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
}

/** A picked file whose bytes the browser can no longer (or not completely) read. */
export class FileUnreadableError extends Error {
  public override readonly name = 'FileUnreadableError';
}

/**
 * The file with its bytes held in memory, independent of where it was picked from.
 *
 * A picked `File` is only a handle. On iOS it may point into iCloud, Mail or a temporary copy that is
 * gone by the time the form is submitted; the upload then sends a body without its content (SCS-C0:
 * Storage answered 400 without a text). Call this right after picking, while the handle is still good.
 * Not for album videos: the whole file is kept in memory.
 * @throws FileUnreadableError when the file is empty or cannot be read completely
 */
export async function readFileIntoMemory(file: File): Promise<File> {
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch (ex) {
    throw new FileUnreadableError(`cannot read the file: ${ex instanceof Error ? ex.name : String(ex)}`);
  }
  if (bytes.byteLength === 0 || bytes.byteLength !== file.size) {
    throw new FileUnreadableError(`read ${bytes.byteLength} of ${file.size} bytes`);
  }
  return new File([bytes], file.name, { type: resolveMimeType(file.name, file.type), lastModified: file.lastModified });
}

export function getExtensionFromMimeType(mimeType: string): string {
  return mimeTypeToExtension(mimeType) ?? '';
}

export function isMimeTypeAccepted(mimeType: string, imagesOnly = false): boolean {
  // common images are always accepted
  if (mimeType.startsWith('image/jpeg') || mimeType.startsWith('image/png')) {
    return true;
  } // pdfs are accepted as normal documents
  if (imagesOnly === false && mimeType.startsWith('application/pdf')) {
    return true;
  }
  return false;
}

export function isOfFileType(pathOrExtension: string, mimeType: string): boolean {
  const _mimeType = getMimeType(pathOrExtension);
  return !!_mimeType?.startsWith(mimeType);
}

export function isImage(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'image');
}

export function isPdf(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'application/pdf');
}

export function isVideo(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'video');
}

// HLS consists of a m3u8 text file and several ts files (video/mp2t, mgep transport stream).
export function isStreamingVideo(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'application/vnd.apple.mpegurl');
}

export function isAudio(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'audio');
}

export function isText(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'text') ||
         isOfFileType(pathOrExtension, 'application/json') ||
         isOfFileType(pathOrExtension, 'application/javascript') ||
         isOfFileType(pathOrExtension, 'application/typescript') ||
         isOfFileType(pathOrExtension, 'application/xml') ||
         isOfFileType(pathOrExtension, 'application/xhtml+xml') ||
         isOfFileType(pathOrExtension, 'application/x-httpd-php') ||
         isOfFileType(pathOrExtension, 'application/x-httpd-cgi') ||
         isOfFileType(pathOrExtension, 'application/x-javascript') ||
         isOfFileType(pathOrExtension, 'application/x-latex') ||
         isOfFileType(pathOrExtension, 'application/x-perl') ||
         isOfFileType(pathOrExtension, 'application/x-shellscript') ||
         isOfFileType(pathOrExtension, 'application/x-sh') ||
         isOfFileType(pathOrExtension, 'application/x-tcl') ||
         isOfFileType(pathOrExtension, 'application/x-tex') ||
         isOfFileType(pathOrExtension, 'application/x-texinfo') ||
         isOfFileType(pathOrExtension, 'application/x-troff') ||
         isOfFileType(pathOrExtension, 'application/x-csh') ||
         isOfFileType(pathOrExtension, 'application/rtf');
}

export function isFont(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'font') ||
    isOfFileType(pathOrExtension, 'application/vnd.ms-fontobject');
}

export function isBinary(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'application/octet-stream');
}

// a document is a file of a well-known application.
// it is not an image, video, audio, pdf, text, or font (e.g. word, powerpoint, excel)
// typically, such a file is not displayed inline but downloaded for further processing.
export function isDocument(pathOrExtension: string): boolean {
  return isOfFileType(pathOrExtension, 'application/x-abiword') ||
        isOfFileType(pathOrExtension, 'application/vnd.amazon.ebook') ||
        isOfFileType(pathOrExtension, 'application/msword') ||
        isOfFileType(pathOrExtension, 'application/vnd.ms-powerpoint') ||
        isOfFileType(pathOrExtension, 'application/vnd.ms-excel') ||
        isOfFileType(pathOrExtension, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') ||
        isOfFileType(pathOrExtension, 'application/vnd.openxmlformats-officedocument.presentationml.presentation') ||
        isOfFileType(pathOrExtension, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') ||
        isOfFileType(pathOrExtension, 'application/epub+zip') ||
        isOfFileType(pathOrExtension, 'application/vnd.oasis.opendocument.presentation') ||
        isOfFileType(pathOrExtension, 'application/vnd.oasis.opendocument.spreadsheet')  ||
        isOfFileType(pathOrExtension, 'application/vnd.oasis.opendocument.text') ||
        isOfFileType(pathOrExtension, 'application/vnd.visio') ||
        isOfFileType(pathOrExtension, 'application/vnd.apple.pages') ||
        isOfFileType(pathOrExtension, 'application/vnd.apple.numbers') ||
        isOfFileType(pathOrExtension, 'application/vnd.apple.keynote');
}

export function isZip(pathOrExtension: string): boolean { 
  return isOfFileType(pathOrExtension, 'application/zip') ||
         isOfFileType(pathOrExtension, 'application/x-zip-compressed') ||
         isOfFileType(pathOrExtension, 'application/x-zip') ||
         isOfFileType(pathOrExtension, 'application/x-compressed') ||
         isOfFileType(pathOrExtension, 'application/x-compress') ||
         isOfFileType(pathOrExtension, 'application/x-tar') ||
         isOfFileType(pathOrExtension, 'application/x-gzip') ||
         isOfFileType(pathOrExtension, 'application/x-bzip2') ||
         isOfFileType(pathOrExtension, 'application/x-bzip') ||
         isOfFileType(pathOrExtension, 'application/x-7z-compressed') ||
         isOfFileType(pathOrExtension, 'application/java-archive') ||
        isOfFileType(pathOrExtension, 'application/vnd.rar') ||
         isOfFileType(pathOrExtension, 'application/vnd.apple.installer+xml');
}

/**
 * Detects whether an error thrown by a Capacitor picker (Camera or FilePicker plugin) is a
 * benign user cancellation (the user opened the picker / camera and then cancelled).
 * The native iOS messages are "User cancelled photos app" and "pickFiles canceled."; web and
 * Android use similar "cancel"-containing messages. Such cancellations are normal control
 * flow, not errors, and must not be reported to Sentry.
 * @param error the rejection thrown by Camera.getPhoto or FilePicker.pickFiles
 * @returns true if the error represents a user cancellation
 */
export function isPickerCancellation(error: unknown): boolean {
  const message = typeof error === 'string'
    ? error
    : (error as { message?: unknown })?.message;
  return typeof message === 'string' && message.toLowerCase().includes('cancel');
}

export function blobToFile(theBlob: Blob, fileName: string): File {
  return new File([theBlob], fileName, { type: theBlob.type, lastModified: Date.now() });
}

/**
 * Convert BASE64 to BLOB
 * @param base64Image Pass Base64 image data to convert into the BLOB
 */
export function convertBase64ToBlob(base64Image: string) {
  // Split into two parts
  const parts = base64Image.split(';base64,');

  // Hold the content type
  const imageType = parts[0].split(':')[1];

  // Decode Base64 string
  const decodedData = Buffer.from(parts[1], 'base64').toString('binary');

  // Create UNIT8ARRAY of size same as row data length
  const uInt8Array = new Uint8Array(decodedData.length);

  // Insert all character code into uInt8Array
  for (let i = 0; i < decodedData.length; ++i) {
    uInt8Array[i] = decodedData.charCodeAt(i);
  }

  // Return BLOB image after conversion
  return new Blob([uInt8Array], { type: imageType });
}

/**
 * Generate a hash from a file (SHA-256)
 * @param file the file to hash
 * @returns the SHA-256 hash as hex string
 */
export async function getFileHash(file: File): Promise<string> {
  const arrayBuffer = await file.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}