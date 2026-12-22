import { hasRendering } from '@okr/content-document-util';
import { AvatarDirectory, DocumentModel } from '@okr/shared-models';
import { getExtensionFromMimeType, reduceLogoName } from '@okr/shared-util-core';

import { ALBUM_EXCLUDED_DOCUMENT_TYPES } from './album.util';

/**
 * Storage path segments (`tenant/{tenantId}/<segment>/…`) whose files are never content (spec 1.238 §6.6):
 * OCR receipts and bill scans, RAG sources, vault files, private exports and invoices, booking and bill
 * vouchers, contract files and file transfers. Most of them have no `docs` entry at all; the list keeps
 * the document browser safe should one ever get one.
 */
export const DOCUMENT_BROWSER_EXCLUDED_PATH_SEGMENTS: readonly string[] = [
  'ocr', 'rag', 'vault', 'private', 'finance', 'contracts', 'file-transfer',
];

const fileName = (path: string): string => path.split('/').pop() ?? '';

/** The directory segments of a storage path (the file name is not one). */
const pathSegments = (path: string): string[] => path.split('/').slice(0, -1);

/**
 * Whether a document is offered by the document browser: a live content document (type not on
 * ALBUM_EXCLUDED_DOCUMENT_TYPES), outside the non-content storage paths, no avatar, and not in the
 * private bucket. The private-bucket files in `docs` are album videos without an mp4 rendering
 * (spec 1.82, `isPrivateVideo` in cms-section-util); their fullPath does not resolve in the default bucket.
 */
export function isBrowsableDocument(doc: DocumentModel): boolean {
  if (doc.isArchived) return false;
  if (ALBUM_EXCLUDED_DOCUMENT_TYPES.includes((doc.type ?? '').toLowerCase())) return false;
  const segments = pathSegments(doc.fullPath ?? '');
  if (segments.some((s) => DOCUMENT_BROWSER_EXCLUDED_PATH_SEGMENTS.includes(s))) return false;
  if (segments.includes(AvatarDirectory)) return false;
  if ((doc.mimeType ?? '').startsWith('video/') && !hasRendering(doc, 'mp4')) return false;
  return true;
}

/** The name a document is listed under: its title, else its file name. */
export function documentLabel(doc: DocumentModel): string {
  return doc.title || fileName(doc.fullPath ?? '');
}

/** Icon name in the `filetypes` set for a document row. */
export function documentFileIconName(mimeType: string): string {
  if (!mimeType) return 'file';
  if (mimeType.startsWith('image/')) return 'image';
  return reduceLogoName(getExtensionFromMimeType(mimeType).toLowerCase()) || 'file';
}

/** One folder of the document browser; `folderKey` '' holds the documents without a (known) folder. */
export interface DocumentFolderGroup {
  folderKey: string;
  name: string;
  documents: DocumentModel[];
}

const byLabel = (a: DocumentModel, b: DocumentModel): number =>
  documentLabel(a).localeCompare(documentLabel(b), undefined, { numeric: true, sensitivity: 'base' });

/**
 * Groups documents by folder: a document is listed in each of its known folders; one without a known
 * folder goes to the unfiled group. Folders sort by name, the unfiled group comes last, and the documents
 * of a group sort naturally by label.
 */
export function groupByFolder(docs: DocumentModel[], folderNames: Map<string, string>): DocumentFolderGroup[] {
  const groups = new Map<string, DocumentModel[]>();
  const add = (key: string, doc: DocumentModel): void => {
    const list = groups.get(key);
    if (list) list.push(doc);
    else groups.set(key, [doc]);
  };
  for (const doc of docs) {
    const known = (doc.folderKeys ?? []).filter((key) => folderNames.has(key));
    if (known.length === 0) add('', doc);
    else known.forEach((key) => add(key, doc));
  }
  const named = [...groups.entries()]
    .filter(([key]) => key !== '')
    .map(([folderKey, documents]) => ({ folderKey, name: folderNames.get(folderKey) ?? '', documents }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  const unfiled = groups.get('');
  const all = unfiled ? [...named, { folderKey: '', name: '', documents: unfiled }] : named;
  return all.map((group) => ({ ...group, documents: [...group.documents].sort(byLabel) }));
}
