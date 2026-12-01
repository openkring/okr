import { DocumentModel } from '@okr/shared-models';

/**
 * `listId` of the file browser's virtual root folder (spec 1.189): the tenant's top-level folders
 * plus every file that sits in no existing folder. There is no `folders` document behind it, so
 * it is never read, never a parent and never written into `folderKeys` — every code path that
 * keys off the `f:` prefix treats the root as «no folder», which is what it is.
 */
export const ROOT_LIST_ID = 'root';

/** Is `listId` the virtual root folder? */
export function isRootListId(listId: string | undefined): boolean {
  return listId === ROOT_LIST_ID;
}

/**
 * Does the document belong at the virtual root — i.e. is it in no existing folder? A document
 * whose only folders are archived, deleted or of another tenant counts as loose, so it stays
 * reachable from the root instead of vanishing.
 * @param folderKeys the okeys of all existing folders of the tenant
 */
export function isLooseDocument(document: DocumentModel, folderKeys: ReadonlySet<string>): boolean {
  return !(document.folderKeys ?? []).some(key => folderKeys.has(key));
}
