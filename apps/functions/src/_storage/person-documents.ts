// apps/functions/src/_storage/person-documents.ts
//
// The personal documents a member uploads in the profile (e.g. a training certificate): files in the private bucket
// without a Firestore document, so the subject-data map cannot reach them. The export, the erasure and the person
// delete trigger find them here, by their folder.

import { privateBucket } from './private-bucket';

/** Row name of these files in the erasure report and in the erasure log (there is no such collection). */
export const PERSON_DOCUMENTS_ROW = 'person-documents';

/** Most bytes of personal documents one export ZIP holds: it is built in memory (512 MiB). */
export const MAX_EXPORT_DOCUMENT_BYTES = 100 * 1024 * 1024;

function isPathSegment(value: string): boolean {
  return value !== '' && value !== '.' && value !== '..' && !value.includes('/');
}

/**
 * The folder, with the closing slash: without it the prefix of person `p1` would also match `p10`. Mirrors
 * `personDocumentsDir` in @okr/content-document-util. `personKey` is the RAW persons document id.
 */
export function personDocumentsPrefix(tenantId: string, personKey: string): string {
  if (!isPathSegment(tenantId) || !isPathSegment(personKey)) {
    throw new Error('personDocumentsPrefix: tenantId and personKey must each be one path segment');
  }
  return `tenant/${tenantId}/person/${personKey}/documents/`;
}

export async function listPersonDocuments(tenantId: string, personKey: string) {
  const [files] = await privateBucket().getFiles({ prefix: personDocumentsPrefix(tenantId, personKey) });
  return files;
}

/** Deletes the documents of a person in one tenant and returns how many there were. Throws when a file remains. */
export async function deletePersonDocuments(tenantId: string, personKey: string): Promise<number> {
  const files = await listPersonDocuments(tenantId, personKey);
  for (const file of files) await file.delete({ ignoreNotFound: true });
  return files.length;
}

export interface ExportDocument {
  readonly id: string;
  /** the original file name, or the id */
  readonly name: string;
  readonly size: number;
}

/**
 * Which documents go into the export ZIP, each under its own entry name, and which are left out because the ZIP would
 * get too large. An entry name never leaves the `documents/` folder of the ZIP and never replaces another one.
 */
export function planExportDocuments(documents: readonly ExportDocument[], maxBytes = MAX_EXPORT_DOCUMENT_BYTES): { included: { id: string; entry: string }[]; skipped: string[] } {
  const used = new Set<string>();
  const included: { id: string; entry: string }[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const document of documents) {
    const name = document.name.replace(/[/\\]/g, '-').replace(/^\.+/, '') || document.id;
    if (total + document.size > maxBytes) {
      skipped.push(name);
      continue;
    }
    total += document.size;
    const key = name.toLowerCase();   // Windows and macOS unpack «A.pdf» and «a.pdf» to one file
    const entry = used.has(key) ? `${document.id}-${name}` : name;
    used.add(entry.toLowerCase());
    included.push({ id: document.id, entry: `documents/${entry}` });
  }
  return { included, skipped };
}
