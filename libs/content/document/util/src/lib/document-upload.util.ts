import { DocumentModel } from '@okr/shared-models';
import { fill, getFullName, resolveMimeType, sanitizeFileName } from '@okr/shared-util-core';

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
 * What to do with a file whose content hash is `sha256`, uploaded by a user of `tenantId`.
 * `existing` is the document stored under that key: undefined = none, 'unreadable' = the read was
 * refused (the content belongs to another tenant — never create a second document, never touch it).
 * A readable document that is not of `tenantId` (a multi-tenant user reading another tenant's doc,
 * or a `system` doc) is refused the same way.
 * `folderKey` '' = no folder (virtual root): a live document stays as it is, an archived one is
 * restored with no folder (only content managers reach the root; the rules admit them).
 */
export function planUpload(sha256: string, existing: DocumentModel | undefined | 'unreadable', folderKey: string, tenantId: string): UploadPlan {
  if (existing === 'unreadable') return { op: 'refused' };
  if (!existing) return { op: 'create' };
  if (!(existing.tenants ?? []).includes(tenantId)) return { op: 'refused' };
  if (existing.isArchived) return { op: 'restore' };
  if (!folderKey) return { op: 'none' };
  return (existing.folderKeys ?? []).includes(folderKey) ? { op: 'none' } : { op: 'addFolder' };
}

/** What linking already stored documents into a folder does: the folder-membership patches to write, and what was skipped. */
export interface DocumentLinkPlan {
  links: { document: DocumentModel; patch: { folderKeys: string[]; isArchived?: false } }[];
  /** titles of the documents that already sit in the folder */
  present: string[];
  /** titles of the documents that are not the tenant's */
  refused: string[];
}

/**
 * Linking documents picked in the document browser into `folderKey`: the same rules as an upload of
 * the same content (`planUpload`), so a linked document is never stored a second time — it only gains
 * the folder (or comes back from the archive into it).
 */
export function planDocumentLinks(documents: DocumentModel[], folderKey: string, tenantId: string): DocumentLinkPlan {
  const plan: DocumentLinkPlan = { links: [], present: [], refused: [] };
  const seen = new Set<string>();
  for (const document of documents) {
    if (seen.has(document.okey)) continue;
    seen.add(document.okey);
    const title = document.title || document.okey;
    const op = planUpload(document.okey, document, folderKey, tenantId).op;
    if (op === 'addFolder') {
      plan.links.push({ document, patch: { folderKeys: [...(document.folderKeys ?? []), folderKey] } });
    } else if (op === 'restore') {
      plan.links.push({ document, patch: { isArchived: false, folderKeys: folderKey ? [folderKey] : [] } });
    } else if (op === 'refused') {
      plan.refused.push(title);
    } else {
      plan.present.push(title);
    }
  }
  return plan;
}

/** The four (already translated) templates of uploadSkipMessage; `{file}`, `{count}`, `{files}` are filled in. */
export interface UploadSkipTexts {
  refusedOne: string;
  refusedMany: string;
  existsOne: string;
  existsMany: string;
}

/**
 * One message for a batch of uploads that summarises the skipped files: first the refused ones,
 * then those that were already there. '' when nothing was skipped.
 */
export function uploadSkipMessage(refused: string[], existing: string[], texts: UploadSkipTexts): string {
  const part = (names: string[], one: string, many: string): string =>
    names.length === 0 ? ''
      : names.length === 1 ? fill(one, { file: names[0] })
        : fill(many, { count: names.length, files: names.join(', ') });
  return [part(refused, texts.refusedOne, texts.refusedMany), part(existing, texts.existsOne, texts.existsMany)]
    .filter((p) => p !== '').join(' ');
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
export function nextVersion(prior: DocumentModel, today: string): string {
  const m = /^(\d+)\.(\d+)$/.exec(prior.version ?? '');
  return m ? `${m[1]}.${Number(m[2]) + 1}` : today;
}

/** Throws when `prior` has the same content (its okey is `input.hash`): a version cannot be its own prior. */
export function buildUploadedDocument(input: UploadedDocumentInput): DocumentModel {
  const { prior } = input;
  if (prior?.okey === input.hash) throw new Error(`buildUploadedDocument: ${input.hash} cannot be a new version of itself`);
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
