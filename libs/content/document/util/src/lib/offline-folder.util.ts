import { DocumentModel } from '@okr/shared-models';

import {
  OfflineDocumentEntry, OfflineDocumentModel, OfflineExtraFile, OfflineFormat, OfflineIndex, OfflineQuotaVerdict, OfflineTarget,
} from './offline-folder.model';
import { hasRendering, resolveRendering } from './rendering.util';

export * from './offline-folder.model';

/** Bundle ids of the native apps that offer «available offline» (kring, bkg, bka). */
export const OFFLINE_FOLDER_APP_IDS: readonly string[] = [
  'org.bkaiser.kring',
  'org.bkaiser.bkg',
  'org.bkaiser.bka',
];
/** Above this download size the user must confirm. */
export const OFFLINE_CONFIRM_BYTES = 200 * 1024 * 1024;
/** Below this much free space after the download the pin is refused. */
export const OFFLINE_MIN_FREE_BYTES = 1024 * 1024 * 1024;
export const OFFLINE_INDEX_VERSION = 1;
/** The only shape a stored file name may have: `files/<docKey>[.<ext>]`. */
export const OFFLINE_FILE_PATTERN = /^files\/[A-Za-z0-9_-]+(\.[a-z0-9]{1,10})?$/;
/**
 * The only shape an extra file name may have: `files/<docKey>.<format|orig>.<ext|bin>`. The dot never occurs in a
 * docKey, so an extra file can never take the name of another document's file (main or extra).
 */
export const OFFLINE_EXTRA_FILE_PATTERN = /^files\/[A-Za-z0-9_-]+\.[a-z0-9]{1,10}\.[a-z0-9]{1,10}$/;
/**
 * `DocumentModel.type` of a drawing version (spec 1.239). Kept equal to `DRAWING_DOCUMENT_TYPE` in
 * `@okr/instruments-vectordraw-data-access`, which this util lib must not import.
 */
export const OFFLINE_DRAWING_TYPE = 'drawing';

/** Whether the offline feature is offered: native build of one of the three apps. */
export function isOfflineFolderApp(isNative: boolean, appId: string | undefined): boolean {
  return isNative && !!appId && OFFLINE_FOLDER_APP_IDS.includes(appId);
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * What to store for a document: the original for pdf and images, else the pdf rendering, else the
 * original. A drawing (spec 1.239 §12) stores its SVG rendering — what a viewer shows, its pictures
 * inline — plus its native file as an extra file. undefined = not stored (no file, or a video).
 */
export function offlineTarget(doc: DocumentModel): OfflineTarget | undefined {
  const mime = doc.mimeType ?? '';
  if (!doc.fullPath || mime.startsWith('video/')) return undefined;
  const drawingSvg = doc.type === OFFLINE_DRAWING_TYPE
    ? (doc.renderings ?? []).find(r => r.format === 'svg' && r.mimeType === 'image/svg+xml' && !!r.fullPath)
    : undefined;
  const base = (path: string): string => doc.hash || `${path}|${doc.dateOfDocLastUpdate}`;
  if (drawingSvg) {
    return {
      docKey: doc.okey,
      format: 'svg',
      path: drawingSvg.fullPath,
      ext: extensionOf(drawingSvg.fullPath),
      bytes: drawingSvg.size ?? 0,
      hash: `${base(drawingSvg.fullPath)}#svg+orig`,
      extra: [{ format: '', path: doc.fullPath, ext: extensionOf(doc.fullPath), bytes: doc.size ?? 0 }],
    };
  }
  const original = mime === 'application/pdf' || mime.startsWith('image/');
  const format: '' | 'pdf' = !original && hasRendering(doc, 'pdf') ? 'pdf' : '';
  const path = resolveRendering(doc, format);
  const bytes = format
    ? (doc.renderings ?? []).find(r => r.format === format)?.size ?? 0
    : doc.size ?? 0;
  return {
    docKey: doc.okey,
    format,
    path,
    ext: extensionOf(path),
    bytes,
    hash: `${base(path)}#${format || 'orig'}`,
  };
}

/** The bytes of all files of a target (main file plus extra files). */
export function offlineTargetBytes(target: OfflineTarget): number {
  return target.bytes + (target.extra ?? []).reduce((sum, e) => sum + e.bytes, 0);
}

/** File name of an extra file of a document (see {@link OFFLINE_EXTRA_FILE_PATTERN}). */
export function offlineExtraFileName(docKey: string, format: OfflineFormat, ext: string): string {
  return `files/${docKey}.${format || 'orig'}.${ext || 'bin'}`;
}

/** Every file name an index entry stores (main file first). */
export function offlineEntryFiles(entry: OfflineDocumentEntry): string[] {
  return [entry.file, ...(entry.extraFiles ?? []).map(e => e.file)];
}

/** The stored file of a document in the given format (main or extra file); undefined = not stored in it. */
export function offlineEntryFile(entry: OfflineDocumentEntry, format: OfflineFormat): string | undefined {
  if (entry.storedFormat === format) return entry.file;
  return (entry.extraFiles ?? []).find(e => e.format === format)?.file;
}

export function estimateOfflineSize(docs: DocumentModel[]): { files: number; bytes: number; skipped: number } {
  let files = 0;
  let bytes = 0;
  let skipped = 0;
  for (const d of docs) {
    const t = offlineTarget(d);
    if (!t) { skipped++; continue; }
    files++;
    bytes += offlineTargetBytes(t);
  }
  return { files, bytes, skipped };
}

export function checkOfflineQuota(bytes: number, freeBytes: number): OfflineQuotaVerdict {
  if (freeBytes - bytes < OFFLINE_MIN_FREE_BYTES) return 'refuse';
  return bytes > OFFLINE_CONFIRM_BYTES ? 'confirm' : 'ok';
}

export function emptyOfflineIndex(): OfflineIndex {
  return { version: OFFLINE_INDEX_VERSION, allowMobileData: false, folders: {}, documents: {} };
}

/** Parses a stored index; garbage, missing or other-version content yields an empty index. */
export function parseOfflineIndex(json: string | undefined): OfflineIndex {
  if (!json) return emptyOfflineIndex();
  try {
    const raw = JSON.parse(json) as Partial<OfflineIndex> | null;
    if (!raw || raw.version !== OFFLINE_INDEX_VERSION) return emptyOfflineIndex();
    return {
      version: OFFLINE_INDEX_VERSION,
      allowMobileData: raw.allowMobileData === true,
      folders: raw.folders ?? {},
      documents: Object.fromEntries(Object.entries(raw.documents ?? {})
        .filter(([k, e]) => typeof e?.file === 'string' && OFFLINE_FILE_PATTERN.test(e.file) && hasSafeExtraFiles(k, e))),
    };
  } catch {
    return emptyOfflineIndex();
  }
}

/**
 * Whether every extra file of an entry has the extra-file shape and belongs to this document. An entry with one
 * bad name (a hand-edited or corrupt index, or an older naming) is dropped as a whole: the next sync downloads the
 * document again and sweeps the unreferenced files — keeping it without the file would never fetch it again.
 */
function hasSafeExtraFiles(docKey: string, entry: OfflineDocumentEntry): boolean {
  if (entry.extraFiles === undefined) return true;
  if (!Array.isArray(entry.extraFiles)) return false;
  return entry.extraFiles.every((e: OfflineExtraFile) => typeof e?.file === 'string' && OFFLINE_EXTRA_FILE_PATTERN.test(e.file)
    && e.file.startsWith(`files/${docKey}.${e.format || 'orig'}.`));
}

export function serializeOfflineIndex(index: OfflineIndex): string {
  return JSON.stringify(index);
}

export function toOfflineModel(doc: DocumentModel): OfflineDocumentModel {
  return {
    okey: doc.okey,
    title: doc.title,
    description: doc.description,
    fullPath: doc.fullPath,
    url: doc.url,
    mimeType: doc.mimeType,
    size: doc.size,
    folderKeys: doc.folderKeys,
    renderings: doc.renderings,
    dateOfDocLastUpdate: doc.dateOfDocLastUpdate,
    hash: doc.hash,
    type: doc.type,
    tags: doc.tags,
    source: doc.source,
    index: doc.index,
  };
}

/** The sub-folders of a folder known to the offline index (from every pinned folder), sorted by name. */
export function offlineChildFolders(index: OfflineIndex, folderKey: string): { okey: string; name: string }[] {
  const children = new Map<string, string>();
  for (const entry of Object.values(index.folders)) {
    for (const [okey, sub] of Object.entries(entry.subfolderNames ?? {})) {
      if (sub.parent === folderKey && okey !== folderKey) children.set(okey, sub.name);
    }
  }
  return [...children].map(([okey, name]) => ({ okey, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The documents of a folder in the offline index; with `recursive`, also those of its sub-folders the index lists. */
export function offlineFolderDocuments(index: OfflineIndex, folderKey: string, recursive: boolean): OfflineDocumentModel[] {
  const keys = new Set([folderKey]);
  if (recursive) {
    let added = true;
    const all = Object.values(index.folders).flatMap(e => Object.entries(e.subfolderNames ?? {}));
    while (added) {
      added = false;
      for (const [okey, sub] of all) {
        if (keys.has(sub.parent) && !keys.has(okey)) {
          keys.add(okey);
          added = true;
        }
      }
    }
  }
  return Object.values(index.documents)
    .filter(e => (e.model.folderKeys ?? []).some(k => keys.has(k)))
    .map(e => e.model);
}

/** The bytes and files a pin would add: documents already stored at their current version are not counted. */
export function unstoredDocuments(index: OfflineIndex, docs: DocumentModel[]): DocumentModel[] {
  return docs.filter(d => {
    const entry = index.documents[d.okey];
    return !entry || entry.hash !== offlineTarget(d)?.hash;
  });
}

/** Formats an index timestamp (ISO) as a short date and time in the given language; an unparsable value is returned as is. */
export function formatOfflineSyncedAt(iso: string, lang: string | undefined): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(`${lang || 'de'}-CH`, { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * Where a document list shows «Offline Daten», for every member of the native apps with the offline gate:
 * `menu` in the list's own context menu, `own` in a «…» of its own (embedded without a context menu),
 * `host` in the toolbar of the page around it (group view), `none` outside those apps.
 */
export type OfflineMenuPlace = 'none' | 'menu' | 'own' | 'host';

export function offlineMenuPlace(enabled: boolean, contextMenuName: string, hoisted: boolean): OfflineMenuPlace {
  if (!enabled) return 'none';
  if (contextMenuName !== 'disable') return 'menu';
  return hoisted ? 'host' : 'own';
}
