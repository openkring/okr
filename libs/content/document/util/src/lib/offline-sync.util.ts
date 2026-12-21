import { DocumentModel } from '@okr/shared-models';

import { OfflineDocumentModel, OfflineFolderEntry, OfflineIndex, OfflineTarget } from './offline-folder.model';
import { offlineTarget, toOfflineModel } from './offline-folder.util';

export interface OfflineSyncInput {
  index: OfflineIndex;
  folderKey: string;
  /** folderKey + all descendants, from live folders (caller computes) */
  folderKeys: string[];
  /** folderKey is in the live folder list */
  folderExists: boolean;
  /** live, non-archived documents of the tenant */
  documents: DocumentModel[];
  /** server snapshot of BOTH reads */
  fromServer: boolean;
  /** ISO timestamp */
  now: string;
}

export interface OfflineSyncPlan {
  /** undefined = folder gone (only on a server answer) */
  folder: OfflineFolderEntry | undefined;
  /** new or changed, ascending by bytes */
  download: OfflineTarget[];
  /** docKeys whose file must be deleted */
  remove: string[];
  /** fresh models of every document in the folder set */
  documents: Record<string, OfflineDocumentModel>;
}

/** DocKeys listed by any folder of the index other than `exceptFolder`. */
function referencedElsewhere(index: OfflineIndex, exceptFolder: string): Set<string> {
  const keys = new Set<string>();
  for (const [key, folder] of Object.entries(index.folders)) {
    if (key !== exceptFolder) folder.documents.forEach(d => keys.add(d));
  }
  return keys;
}

/**
 * Decides what to download, replace and delete for one pinned folder. Deletion happens only on a
 * server answer: a cache answer may be incomplete or stale and must never wipe the offline copy.
 */
export function planOfflineSync(input: OfflineSyncInput): OfflineSyncPlan {
  const { index, folderKey, folderKeys, fromServer, now } = input;
  const previous = index.folders[folderKey];
  const previousDocs = previous?.documents ?? [];
  const scope = new Set(folderKeys);

  const models: Record<string, OfflineDocumentModel> = {};
  const targets: OfflineTarget[] = [];
  for (const doc of input.documents) {
    if (!(doc.folderKeys ?? []).some(k => scope.has(k))) continue;
    models[doc.okey] = toOfflineModel(doc);
    const target = offlineTarget(doc);
    if (target) targets.push(target);
  }

  const folderGone = fromServer && !input.folderExists;
  const liveKeys = folderGone ? [] : targets.map(t => t.docKey);
  const documentKeys = fromServer ? liveKeys : [...new Set([...previousDocs, ...liveKeys])];

  const download = folderGone
    ? []
    : targets
        .filter(t => index.documents[t.docKey]?.hash !== t.hash)
        .sort((a, b) => a.bytes - b.bytes);

  let remove: string[] = [];
  if (fromServer) {
    const keep = new Set(documentKeys);
    const shared = referencedElsewhere(index, folderKey);
    remove = previousDocs.filter(k => !keep.has(k) && !shared.has(k));
  }

  const folder: OfflineFolderEntry | undefined = folderGone
    ? undefined
    : {
        name: previous?.name ?? '',
        parents: previous?.parents ?? [],
        pinnedAt: previous?.pinnedAt ?? now,
        syncedAt: now,
        subfolders: folderKeys.filter(k => k !== folderKey),
        documents: documentKeys,
      };

  return { folder, download, remove, documents: folderGone ? {} : models };
}

/** Unpins a folder; returns the new index and the docKeys no other folder still needs. */
export function removeOfflineFolder(
  index: OfflineIndex,
  folderKey: string,
): { index: OfflineIndex; remove: string[] } {
  const entry = index.folders[folderKey];
  if (!entry) return { index, remove: [] };
  const shared = referencedElsewhere(index, folderKey);
  const remove = entry.documents.filter(k => !shared.has(k));
  const folders = { ...index.folders };
  delete folders[folderKey];
  const documents = { ...index.documents };
  remove.forEach(k => delete documents[k]);
  return { index: { ...index, folders, documents }, remove };
}
