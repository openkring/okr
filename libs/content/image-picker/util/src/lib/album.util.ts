import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { AvatarDirectory, DocumentModel, ImageConfig, ImageType } from '@okr/shared-models';
import { avatarRef, iconRef } from '@okr/shared-util-core';

const fileName = (path: string): string => path.split('/').pop() ?? '';
const withoutExtension = (name: string): string => name.replace(/\.[^./]+$/, '');

/** Whether a document belongs in the album picker: a live image that is neither an avatar nor a logo asset. */
export function isAlbumImage(doc: DocumentModel): boolean {
  if (!IMAGE_MIMETYPES.includes(doc.mimeType)) return false;
  if (doc.isArchived) return false;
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
