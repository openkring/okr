import { DocumentModel, FolderModel, UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';

// Same role set as canManageFolders in @okr/content-folder-util — kept local to avoid a
// document/util → folder/util dependency for three lines.
function canManageDocuments(currentUser?: UserModel, isGroupAdmin = false): boolean {
  return hasRole('contentAdmin', currentUser) || hasRole('privileged', currentUser) || isGroupAdmin;
}

/** The document's author (uploader). Legacy docs without authorKey never match. */
export function isDocumentAuthor(doc?: DocumentModel, currentUser?: UserModel): boolean {
  const authorKey = doc?.authorKey ?? '';
  return authorKey.length > 0 && authorKey === currentUser?.personKey;
}

/** May the user add files to the given folder? Members only into membersMayUpload folders. */
export function canUploadToFolder(folder?: FolderModel, currentUser?: UserModel, isGroupAdmin = false): boolean {
  if (canManageDocuments(currentUser, isGroupAdmin)) return true;
  return folder?.membersMayUpload === true && hasRole('registered', currentUser);
}

/** May the user edit the metadata / upload a new version of the given document? */
export function canEditDocument(doc?: DocumentModel, folder?: FolderModel, currentUser?: UserModel, isGroupAdmin = false): boolean {
  if (canManageDocuments(currentUser, isGroupAdmin)) return true;
  return folder?.membersMayUpload === true && isDocumentAuthor(doc, currentUser);
}

/**
 * May the user delete the given document? Deliberately narrower than edit:
 * admin and group-admin (moderation), or the author on their own upload.
 */
export function canDeleteDocument(doc?: DocumentModel, folder?: FolderModel, currentUser?: UserModel, isGroupAdmin = false): boolean {
  if (hasRole('admin', currentUser) || isGroupAdmin) return true;
  return folder?.membersMayUpload === true && isDocumentAuthor(doc, currentUser);
}

/**
 * May the user delete this document with a PLAIN CLIENT WRITE?
 *
 * Mirrors the `allow delete` branch of `match /docs/{id}` in `firestore.rules`: admin, the
 * author, or the owner of the document's FIRST folder (`folderKeys[0]` — the rules read
 * exactly that entry). Group admin-ship is not among them and cannot be, because rules
 * cannot scan `GroupModel.admins` (a list of maps); a group admin who fails this check
 * deletes through the `deleteGroupContent` Cloud Function instead.
 *
 * Keep in sync with firestore.rules.
 */
export function canDeleteDocumentDirectly(doc?: DocumentModel, folder?: FolderModel, currentUser?: UserModel): boolean {
  if (hasRole('admin', currentUser)) return true;
  if (isDocumentAuthor(doc, currentUser)) return true;
  const primaryFolderKey = doc?.folderKeys?.[0] ?? '';
  const ownerKey = folder?.ownerKey ?? '';
  return primaryFolderKey !== '' && primaryFolderKey === folder?.okey
    && ownerKey !== '' && ownerKey === currentUser?.personKey;
}

/**
 * May the member put files into / take files out of this folder (spec 1.190 §5.5)?
 * Mirrors `mayUploadInto` in `firestore.rules`: a folder that admits member uploads or that the
 * caller owns, and no learning room. The tenant check of the rules is implicit — a client only
 * ever reads folders of its own tenant.
 *
 * Keep in sync with firestore.rules.
 */
export function mayUploadIntoFolder(folder: FolderModel | undefined, currentUser: UserModel | undefined): boolean {
  const personKey = currentUser?.personKey ?? '';
  if (!folder || personKey === '') return false;
  if (folder.learningRoom === true) return false;
  return folder.membersMayUpload === true || (folder.ownerKey ?? '') === personKey;
}

/**
 * May the user save a new version of `prior` into `folder` (a new doc, authored by the caller,
 * whose priorVersionKey is `prior`)? The prior must be live and sit in that folder.
 *
 * Keep in sync with firestore.rules.
 */
export function canSaveNewVersion(prior: DocumentModel, folder: FolderModel | undefined, currentUser?: UserModel): boolean {
  if (canManageDocuments(currentUser)) return true;
  return mayUploadIntoFolder(folder, currentUser)
    && prior.isArchived !== true
    && (prior.folderKeys ?? []).includes(folder?.okey ?? '');
}

// The rules' docAllFoldersOk: one to three folder keys, each found in `folders` and passing.
function allFoldersPass(keys: string[], folders: FolderModel[], currentUser?: UserModel): boolean {
  if (keys.length < 1 || keys.length > 3) return false;
  return keys.every((key) => mayUploadIntoFolder(folders.find((f) => f.okey === key), currentUser));
}

/**
 * May the user archive the document? Every folder of `doc.folderKeys` (one to three) must be
 * among `folders` and pass mayUploadIntoFolder.
 *
 * Keep in sync with firestore.rules.
 */
export function canArchiveDocument(doc: DocumentModel, folders: FolderModel[], currentUser?: UserModel): boolean {
  if (canManageDocuments(currentUser)) return true;
  return allFoldersPass(doc.folderKeys ?? [], folders, currentUser);
}

// The rules' mayPutIntoFor (final review C1): a folder the member puts a document INTO passes
// mayUploadIntoFolder, and a folder they own only for a document they authored. Otherwise their own
// folder would become a colleague's first folder and the folder-owner rows would hand them its
// metadata and a hard delete.
function mayPutInto(doc: DocumentModel, folder: FolderModel | undefined, currentUser?: UserModel): boolean {
  return mayUploadIntoFolder(folder, currentUser)
    && ((folder?.ownerKey ?? '') !== currentUser?.personKey || isDocumentAuthor(doc, currentUser));
}

// The rules' newFirstFolderOk: a folder that moves to the front without being the one added.
function newFirstFolderOk(doc: DocumentModel, folder: FolderModel | undefined, currentUser?: UserModel): boolean {
  if (!folder || folder.learningRoom === true) return false;
  return (folder.ownerKey ?? '') !== currentUser?.personKey || isDocumentAuthor(doc, currentUser);
}

/**
 * May the user take the document out of `folder` (its other folders stay)? Never its last folder:
 * a file is archived, not left without a folder.
 *
 * When `folder` is the document's FIRST folder, the next one (`nextFirst`, the FolderModel of
 * `doc.folderKeys[1]`) moves to the front and must be no learning room and no folder the member
 * owns (unless they authored the document). Without it, such a removal is refused.
 *
 * The rules additionally refuse when the document's FIRST folder is a learning room; this mirror
 * only sees that when that folder is the one passed in.
 *
 * Keep in sync with firestore.rules.
 */
export function canRemoveFromFolder(doc: DocumentModel, folder: FolderModel | undefined, currentUser?: UserModel, nextFirst?: FolderModel): boolean {
  if (canManageDocuments(currentUser)) return true;
  const keys = doc.folderKeys ?? [];
  if (keys.length < 2 || !keys.includes(folder?.okey ?? '') || !mayUploadIntoFolder(folder, currentUser)) return false;
  if (keys[0] !== folder?.okey) return true;
  return nextFirst?.okey === keys[1] && newFirstFolderOk(doc, nextFirst, currentUser);
}

/**
 * May the user move the document from folder `from` to folder `to` (one key swapped)?
 * A folder the member owns is a target only for their own document.
 *
 * DocumentStore.moveToFolder drops `from` and appends `to`: when `from` is the first of several
 * folders, the next one (`nextFirst`, the FolderModel of `doc.folderKeys[1]`) moves to the front
 * and must pass like a removal's. Without it, such a move is refused.
 *
 * The rules additionally refuse when the document's FIRST folder is a learning room; this mirror
 * only sees that when that folder is the one passed in.
 *
 * Keep in sync with firestore.rules.
 */
export function canMoveDocument(doc: DocumentModel, from: FolderModel | undefined, to: FolderModel | undefined, currentUser?: UserModel, nextFirst?: FolderModel): boolean {
  if (canManageDocuments(currentUser)) return true;
  const keys = doc.folderKeys ?? [];
  if (!keys.includes(from?.okey ?? '') || keys.includes(to?.okey ?? '')
    || !mayUploadIntoFolder(from, currentUser) || !mayPutInto(doc, to, currentUser)) return false;
  if (keys.length < 2 || keys[0] !== from?.okey) return true;
  return nextFirst?.okey === keys[1] && newFirstFolderOk(doc, nextFirst, currentUser);
}

/**
 * May the user add the document to `folder` (the same content added again)? A live document that
 * already sits in a folder gains one more; an archived one is restored into exactly that folder,
 * which needs its stored folders (`archivedFolders`, the FolderModels of `doc.folderKeys`) to pass
 * the archive condition — whoever may archive a file may restore it. Without them a restore is refused.
 * A folder the member owns is a target only for their own document (final review C1).
 *
 * The rules additionally refuse when the document's FIRST folder is a learning room; this mirror
 * only sees that when that folder is among the folders passed in.
 *
 * Keep in sync with firestore.rules.
 */
export function canAddToFolder(doc: DocumentModel, folder: FolderModel | undefined, currentUser?: UserModel, archivedFolders: FolderModel[] = []): boolean {
  if (canManageDocuments(currentUser)) return true;
  if (!mayPutInto(doc, folder, currentUser)) return false;
  const keys = doc.folderKeys ?? [];
  if (doc.isArchived === true) return allFoldersPass(keys, archivedFolders, currentUser);
  return keys.length >= 1 && !keys.includes(folder?.okey ?? '');
}
