import { isLooseDocument } from '@okr/content-document-util';
import { rootFolders } from '@okr/content-folder-util';
import { DocumentModel, FolderModel } from '@okr/shared-models';

import { NameItem, assignNames, displayName, folderDisplayName, toLocalName } from './sync-names';
import { NameAssignment, SyncScope, TreeEntry } from './sync.types';

/**
 * The folders and files that appear below `<root>/<tenantId>` on the Mac, with their local paths.
 *
 * - member: one top folder per group in `scope.groupKeys` that has a folder with `okey = groupKey`
 *   (named by the group), no loose files.
 * - admin: the root folders plus the loose files (in no existing folder).
 * - Only non-archived items; only chain heads (a document that another live document names as its
 *   `priorVersionKey` is hidden); a document appears once per folder of the tree it is in; a folder
 *   sits under `parents[0]` only; a parent cycle is cut at the first repeat.
 * @param previous the name choices of the last run, so suffixes stay stable
 */
export function buildTree(
  folders: FolderModel[],
  docs: DocumentModel[],
  groups: { okey: string; name: string }[],
  scope: SyncScope,
  previous: NameAssignment[],
): { entries: TreeEntry[]; names: NameAssignment[] } {
  const liveFolders = folders.filter(f => !f.isArchived);
  const liveDocs = docs.filter(d => !d.isArchived);
  const superseded = new Set(liveDocs.map(d => d.priorVersionKey).filter(key => !!key));
  const heads = liveDocs.filter(d => !superseded.has(d.okey));

  const children = new Map<string, FolderModel[]>();
  for (const folder of liveFolders) {
    const parent = folder.parents?.[0];
    if (!parent || parent === folder.okey) continue;
    children.set(parent, [...(children.get(parent) ?? []), folder]);
  }
  const docsByFolder = new Map<string, DocumentModel[]>();
  for (const doc of heads) {
    for (const key of new Set(doc.folderKeys ?? [])) docsByFolder.set(key, [...(docsByFolder.get(key) ?? []), doc]);
  }

  // the top level: folders (with the local name they get) and, for admins, the loose files
  const groupName = new Map(groups.map(g => [g.okey, g.name]));
  let top: { folder: FolderModel; display: string }[];
  let looseFiles: DocumentModel[] = [];
  if (scope.kind === 'member') {
    const byKey = new Map(liveFolders.map(f => [f.okey, f]));
    top = [...new Set(scope.groupKeys)]
      .map(key => byKey.get(key))
      .filter((f): f is FolderModel => !!f)
      .map(folder => ({ folder, display: groupName.get(folder.okey) ?? folderDisplayName(folder) }));
  } else {
    top = rootFolders(liveFolders).map(folder => ({ folder, display: folderDisplayName(folder) }));
    const folderKeys = new Set(liveFolders.map(f => f.okey));
    looseFiles = heads.filter(d => isLooseDocument(d, folderKeys));
  }

  const entries: TreeEntry[] = [];
  const names: NameAssignment[] = [];

  // pass 1: which level each folder is shown on (first visit wins; cycles and doubles are cut), so a
  // folder that is skipped later does not take a name slot on the level it is skipped on
  const placedUnder = new Map<string, string>();
  const place = (parentKey: string, subFolders: FolderModel[]): void => {
    for (const folder of subFolders) {
      if (placedUnder.has(folder.okey)) continue;
      placedUnder.set(folder.okey, parentKey);
      place(folder.okey, [...(children.get(folder.okey) ?? [])].sort(byName));
    }
  };
  place('', top.map(t => t.folder));

  const emitLevel = (parentKey: string, parentPath: string, subFolders: { folder: FolderModel; display: string }[], files: DocumentModel[]): void => {
    const items: NameItem[] = [
      ...subFolders.filter(s => placedUnder.get(s.folder.okey) === parentKey).map(s => ({ okey: s.folder.okey, folderKey: parentKey, name: toLocalName(s.display), kind: 'folder' as const, created: '' })),
      ...files.map(d => ({ okey: d.okey, folderKey: parentKey, name: toLocalName(displayName(d)), kind: 'file' as const, created: d.dateOfDocCreation ?? '' })),
    ];
    const assigned = assignNames(items, previous);
    names.push(...assigned);
    const nameOf = new Map(assigned.map((a, i) => [`${items[i].kind}:${a.okey}`, a.name]));
    const path = (name: string) => (parentPath ? `${parentPath}/${name}` : name);

    for (const { folder } of subFolders.filter(s => placedUnder.get(s.folder.okey) === parentKey)) {
      const relPath = path(nameOf.get(`folder:${folder.okey}`) as string);
      entries.push({ relPath, kind: 'folder', okey: folder.okey, folderKey: parentKey });
      const sub = [...(children.get(folder.okey) ?? [])].sort(byName).map(f => ({ folder: f, display: folderDisplayName(f) }));
      emitLevel(folder.okey, relPath, sub, [...(docsByFolder.get(folder.okey) ?? [])]);
    }
    for (const doc of files) {
      entries.push({ relPath: path(nameOf.get(`file:${doc.okey}`) as string), kind: 'file', okey: doc.okey, folderKey: parentKey });
    }
  };

  emitLevel('', '', top, looseFiles);
  return { entries, names };
}

function byName(a: FolderModel, b: FolderModel): number {
  return folderDisplayName(a).localeCompare(folderDisplayName(b), 'de', { sensitivity: 'base' }) || a.okey.localeCompare(b.okey);
}
