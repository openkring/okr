/**
 * Pure helpers for the personal documents of a person (e.g. a training certificate), kept in the private bucket under
 * `tenant/<tenantId>/person/<personKey>/documents/<documentId>`. There is no Firestore document: the `docs`
 * collection is readable by the whole tenant, these files only by the person, privileged and memberAdmin
 * (storage-private.rules). The original file name therefore travels as custom metadata of the object.
 */
import { DateFormat, convertDateFormatToString } from '@okr/shared-util-core';

/** Custom metadata key of the original file name. */
export const PERSON_DOCUMENT_NAME_KEY = 'name';

/** 25 MB, the same number as in storage-private.rules. */
export const MAX_PERSON_DOCUMENT_BYTES = 25 * 1024 * 1024;

export interface PersonDocument {
  /** the document id, i.e. the last segment of the storage path */
  readonly key: string;
  readonly name: string;
  readonly size: number;
  /** StoreDateTime of the upload, '' if unknown */
  readonly uploadedAt: string;
}

/** The part of the Storage object metadata that is read here. */
export interface PersonDocumentMetadata {
  readonly name: string;
  readonly size?: number;
  readonly timeCreated?: string;
  readonly customMetadata?: Record<string, string>;
}

function isPathSegment(value: string): boolean {
  return value !== '' && value !== '.' && value !== '..' && !value.includes('/');
}

/** The folder of a person's documents. Throws on a key that would lead to another folder. */
export function personDocumentsDir(tenantId: string, personKey: string): string {
  if (!isPathSegment(tenantId) || !isPathSegment(personKey)) {
    throw new Error('personDocumentsDir: tenantId and personKey must each be one path segment');
  }
  return `tenant/${tenantId}/person/${personKey}/documents`;
}

export function personDocumentPath(tenantId: string, personKey: string, documentId: string): string {
  if (!isPathSegment(documentId)) throw new Error('personDocumentPath: documentId must be one path segment');
  return `${personDocumentsDir(tenantId, personKey)}/${documentId}`;
}

/** An object without a stored file name shows its document id. */
export function toPersonDocument(metadata: PersonDocumentMetadata): PersonDocument {
  return {
    key: metadata.name,
    name: metadata.customMetadata?.[PERSON_DOCUMENT_NAME_KEY]?.trim() || metadata.name,
    size: metadata.size ?? 0,
    // Storage sends '2026-12-31T10:20:30.123Z'; DateFormat.IsoDateTime has neither milliseconds nor 'Z'
    uploadedAt: metadata.timeCreated
      ? convertDateFormatToString(metadata.timeCreated.slice(0, 19), DateFormat.IsoDateTime, DateFormat.StoreDateTime, false)
      : '',
  };
}

/** Newest first, then by name. */
export function sortPersonDocuments(documents: readonly PersonDocument[]): PersonDocument[] {
  return [...documents].sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || a.name.localeCompare(b.name));
}

/** Splits picked files into those that may be uploaded and those the storage rules would refuse for their size. */
export function splitBySize<T extends { readonly size: number }>(files: readonly T[], maxBytes = MAX_PERSON_DOCUMENT_BYTES): { accepted: T[]; tooLarge: T[] } {
  return {
    accepted: files.filter((f) => f.size <= maxBytes),
    tooLarge: files.filter((f) => f.size > maxBytes),
  };
}
