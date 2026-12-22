import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { AvatarDirectory, DocumentModel, ImageConfig, ImageType } from '@okr/shared-models';
import { avatarRef, iconRef } from '@okr/shared-util-core';

const fileName = (path: string): string => path.split('/').pop() ?? '';
const withoutExtension = (name: string): string => name.replace(/\.[^./]+$/, '');

/**
 * `document_type` items whose files never belong on a page (spec 1.200 §7.5): books, money, staff,
 * contracts and letters. An image of these types (a scanned receipt, a passport copy) stays out of
 * the album picker. Vouchers and contract files live in their own collections and private bucket,
 * and the private-bucket files in `docs` are videos only, so neither can show up here anyway.
 */
export const ALBUM_EXCLUDED_DOCUMENT_TYPES: readonly string[] = ['accounting', 'finance', 'hr', 'legal', 'corr'];

/**
 * Whether a document belongs in the album picker: a live image that is neither an avatar nor a
 * logo asset, and whose type is content (not on ALBUM_EXCLUDED_DOCUMENT_TYPES).
 */
export function isAlbumImage(doc: DocumentModel): boolean {
  if (!IMAGE_MIMETYPES.includes(doc.mimeType)) return false;
  if (doc.isArchived) return false;
  if (ALBUM_EXCLUDED_DOCUMENT_TYPES.includes((doc.type ?? '').toLowerCase())) return false;
  const path = doc.fullPath ?? '';
  if (path.includes(`/${AvatarDirectory}/`)) return false;
  if (path.startsWith('logo/')) return false;
  return true;
}

/** Case-insensitive substring search over file name, title, tags and folder names; an empty term matches. */
export function matchesAlbumSearch(doc: DocumentModel, term: string, folderNames: Map<string, string>): boolean {
  const needle = term.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    fileName(doc.fullPath ?? ''),
    doc.title,
    doc.tags,
    ...(doc.folderKeys ?? []).map((key) => folderNames.get(key) ?? ''),
  ];
  return haystack.some((text) => (text ?? '').toLowerCase().includes(needle));
}

/** The image config of an album document: no upload, it points at the existing file. */
export function albumImageConfig(doc: DocumentModel): ImageConfig {
  const label = doc.title || withoutExtension(fileName(doc.fullPath ?? ''));
  return {
    url: doc.fullPath,
    label,
    altText: doc.altText || label,
    credit: doc.credit,
    documentKey: doc.okey,
    type: ImageType.Image,
    actionUrl: '',
    overlay: '',
  };
}

/** The image config of a person's or org's avatar (resolved at render time via the avatar reference). */
export function subjectImageConfig(modelType: 'person' | 'org', okey: string, name: string): ImageConfig {
  return {
    url: avatarRef(modelType, okey),
    label: name,
    altText: name,
    credit: '',
    type: ImageType.Image,
    actionUrl: '',
    overlay: '',
  };
}

/** The image config of an icon from the icon repository, given as «set:name» or «name». */
export function iconImageConfig(qualifiedName: string): ImageConfig {
  const name = qualifiedName.split(':').pop() ?? qualifiedName;
  return {
    url: iconRef(qualifiedName),
    label: name,
    altText: name,
    credit: '',
    type: ImageType.Image,
    actionUrl: '',
    overlay: '',
  };
}

/**
 * The documents, newest first by `dateOfDocCreation` (StoreDate strings sort lexically). The picker
 * queries `docs` on the indexed default order (`dateOfDocLastUpdate`) and sorts here: a Firestore
 * `orderBy('dateOfDocCreation', 'desc')` needs a composite index that does not exist.
 */
export function newestFirst(docs: readonly DocumentModel[]): DocumentModel[] {
  return [...docs].sort((a, b) => (b.dateOfDocCreation ?? '').localeCompare(a.dateOfDocCreation ?? ''));
}
