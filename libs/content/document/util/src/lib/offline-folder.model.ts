import { DocumentModel } from '@okr/shared-models';

/** The document fields kept in the offline index — enough to list and open a document without Firestore. */
export type OfflineDocumentModel = Pick<DocumentModel, 'okey' | 'title' | 'description' | 'fullPath' | 'url'
  | 'mimeType' | 'size' | 'folderKeys' | 'renderings' | 'dateOfDocLastUpdate' | 'hash' | 'type' | 'tags' | 'source' | 'index'>;

export interface OfflineDocumentEntry {
  model: OfflineDocumentModel;
  storedFormat: '' | 'pdf';   // '' = the original file, 'pdf' = its pdf rendering
  file: string;               // file name within the offline area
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

/** What to download for one document. */
export interface OfflineTarget {
  docKey: string;
  format: '' | 'pdf';
  path: string;   // storage path
  ext: string;
  bytes: number;
  hash: string;
}

export type OfflineQuotaVerdict = 'ok' | 'confirm' | 'refuse';
