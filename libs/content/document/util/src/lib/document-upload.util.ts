import { DocumentModel } from '@okr/shared-models';
import { getFullName, resolveMimeType, sanitizeFileName } from '@okr/shared-util-core';

/**
 * The one way an uploaded file becomes a DocumentModel — shared by the app (DocumentStore.addFiles)
 * and the macOS file sync (a Node program, so nothing here takes a File or touches Angular).
 * Owner rule: a document's okey is the SHA-256 (lowercase hex) of the file content, `hash` holds the
 * same value, and the same content is the same document (spec 1.190 §5.5).
 */

/** Storage path of an uploaded document: `tenant/<tenantId>/document/<sha256>/<safe file name>`. */
export function contentDocumentPath(tenantId: string, sha256: string, fileName: string): string {
  return `tenant/${tenantId}/document/${sha256}/${sanitizeFileName(fileName)}`;
}

export type UploadPlan = { op: 'create' } | { op: 'addFolder' } | { op: 'restore' } | { op: 'none' } | { op: 'refused' };

/**
 * What to do with a file whose content hash is `sha256`.
 * `existing` is the document stored under that key: undefined = none, 'unreadable' = the read was
 * refused (the content belongs to another tenant — never create a second document, never touch it).
 * `folderKey` '' = no folder (virtual root): nothing to add the document to.
 */
export function planUpload(sha256: string, existing: DocumentModel | undefined | 'unreadable', folderKey: string): UploadPlan {
  if (existing === 'unreadable') return { op: 'refused' };
  if (!existing) return { op: 'create' };
  if (!folderKey) return { op: 'none' };
  if (existing.isArchived) return { op: 'restore' };
  return (existing.folderKeys ?? []).includes(folderKey) ? { op: 'none' } : { op: 'addFolder' };
}

export interface UploadedDocumentInput {
  tenantId: string;
  fullPath: string;
  fileName: string;
  mimeType: string;
  size: number;
  hash: string; // SHA-256 hex of the content = the document's okey
  url: string;
  folderKeys: string[];
  author: { personKey: string; firstName: string; lastName: string };
  prior?: DocumentModel;
  today: string;
}

/** `'1.0'` → `'1.1'`; anything that is not `<major>.<minor>` is replaced by `today`. */
function nextVersion(prior: DocumentModel, today: string): string {
  const m = /^(\d+)\.(\d+)$/.exec(prior.version ?? '');
  return m ? `${m[1]}.${Number(m[2]) + 1}` : today;
}

export function buildUploadedDocument(input: UploadedDocumentInput): DocumentModel {
  const { prior } = input;
  const baseName = input.fileName.replace(/\.[^./]+$/, '') || input.fileName;
  const doc = new DocumentModel(input.tenantId);
  doc.okey = input.hash;
  doc.hash = input.hash;
  doc.title = prior?.title ?? baseName;
  doc.description = prior?.description ?? baseName;
  doc.altText = prior?.altText ?? baseName;
  doc.fullPath = input.fullPath;
  doc.mimeType = resolveMimeType(input.fileName, input.mimeType);
  doc.size = input.size;
  doc.source = 'storage';
  doc.url = input.url;
  doc.folderKeys = [...input.folderKeys];
  doc.authorKey = input.author.personKey;
  doc.authorName = getFullName(input.author.firstName, input.author.lastName);
  doc.dateOfDocCreation = input.today;
  doc.dateOfDocLastUpdate = input.today;
  doc.priorVersionKey = prior?.okey ?? '';
  doc.version = prior ? nextVersion(prior, input.today) : '1.0';
  return doc;
}
