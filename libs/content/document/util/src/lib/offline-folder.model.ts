import { DocumentModel } from '@okr/shared-models';

/** The document fields kept in the offline index — enough to list and open a document without Firestore. */
export type OfflineDocumentModel = Pick<DocumentModel, 'okey' | 'title' | 'description' | 'fullPath' | 'url'
  | 'mimeType' | 'size' | 'folderKeys' | 'renderings' | 'dateOfDocLastUpdate' | 'hash' | 'type' | 'tags' | 'source' | 'index'>;

/** Which file of a document is stored: '' = the original, else the rendering of that format. */
export type OfflineFormat = '' | 'pdf' | 'svg';

/** A further file stored with a document, next to its main file (a drawing's native file, spec 1.239 §12). */
export interface OfflineExtraFile {
  format: OfflineFormat;
  file: string;               // file name within the offline area: `files/<docKey>.<format|orig>.<ext|bin>`
  path?: string;              // the storage path it was downloaded from
}

export interface OfflineDocumentEntry {
  model: OfflineDocumentModel;
  storedFormat: OfflineFormat; // what `file` holds: '' = the original file, 'pdf' / 'svg' = that rendering
  file: string;               // file name within the offline area
  /** the storage path `file` was downloaded from (absent in older indexes): what a consumer checks before trusting it */
  path?: string;
  /** further files of the document (absent for most documents and in older indexes) */
  extraFiles?: OfflineExtraFile[];
  bytes: number;
  hash: string;
  storedAt: string;
}

export interface OfflineFolderEntry {
  name: string;
  parents: string[];
  pinnedAt: string;
  syncedAt: string;
  subfolders: string[];
  /** name and direct parent of each sub-folder, so the offline list can show them without Firestore; absent in older indexes */
  subfolderNames?: Record<string, OfflineSubfolder>;
  documents: string[];
}

export interface OfflineSubfolder {
  name: string;
  parent: string;
}

export interface OfflineIndex {
  version: 1;
  allowMobileData: boolean;
  folders: Record<string, OfflineFolderEntry>;
  documents: Record<string, OfflineDocumentEntry>;
}

/** One further file to download with a document (see {@link OfflineExtraFile}). */
export interface OfflineExtraTarget {
  format: OfflineFormat;
  path: string;   // storage path
  ext: string;
  bytes: number;
}

/** What to download for one document. */
export interface OfflineTarget {
  docKey: string;
  format: OfflineFormat;
  path: string;   // storage path
  ext: string;
  bytes: number;  // of the main file; extra files carry their own
  hash: string;
  /** further files stored with the main file; the document counts as stored only once all of them are */
  extra?: OfflineExtraTarget[];
}

export type OfflineQuotaVerdict = 'ok' | 'confirm' | 'refuse';
