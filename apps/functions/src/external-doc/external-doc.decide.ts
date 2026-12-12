import { ExternalDocModel, type FolderModel, type UserModel } from '@okr/shared-models';
import { mayUploadIntoFolder } from '@okr/content-document-util';
import { sanitizeFileName, zurichStoreDateTime } from '@okr/shared-util-core';
import type { ExportPlan } from './gdrive-client';

export type { ExportPlan };

/** An import runs only after the document has been quiet this long (autosave sends a notification per edit). */
export const EXTDOC_QUIET_MS = 10 * 60_000;
/** A watch channel is renewed once it expires within this time. */
export const EXTDOC_RENEW_AHEAD_MS = 3 * 3_600_000;

const GOOGLE_APPS_PREFIX = 'application/vnd.google-apps.';
const EXPORTABLE = new Set(['document', 'spreadsheet', 'presentation', 'drawing']);

/** A Drive file that cannot become a snapshot (form, folder, shortcut, …). */
export class UnsupportedFileError extends Error {
  public constructor(message = 'unsupported drive file type') {
    super(message);
    this.name = 'UnsupportedFileError';
  }
}

/**
 * Uploaded binaries taken over as they are. An allowlist, not a denylist: the Drive mime type is chosen by whoever
 * uploaded the file and becomes the stored contentType, so html/svg/xml must never pass (stored XSS).
 */
const DOWNLOADABLE = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/** Google-native office files are exported as PDF, allowlisted office binaries are downloaded as they are. */
export function exportPlan(driveMime: string): ExportPlan {
  if (!driveMime.startsWith(GOOGLE_APPS_PREFIX)) {
    if (DOWNLOADABLE.has(driveMime)) return { kind: 'download', mimeType: driveMime };
    throw new UnsupportedFileError();
  }
  if (EXPORTABLE.has(driveMime.slice(GOOGLE_APPS_PREFIX.length))) return { kind: 'export', mimeType: 'application/pdf' };
  throw new UnsupportedFileError();
}

/**
 * True when a change is pending and nothing has changed for EXTDOC_QUIET_MS. `pendingChangeAt` is a
 * Zurich wall-clock StoreDateTime, so the cutoff is expressed in the same frame and compared as a
 * fixed-width string (no zone conversion of the stored value needed).
 */
export function dueForImport(ref: ExternalDocModel, nowMs: number): boolean {
  if (!ref.autoImport || ref.upstreamGone || !ref.pendingChangeAt) return false;
  return ref.pendingChangeAt <= zurichStoreDateTime(new Date(nowMs - EXTDOC_QUIET_MS));
}

/**
 * True when the watch channel is missing, expired or expires within EXTDOC_RENEW_AHEAD_MS. A ref without auto-import
 * needs no channel (notifications only feed auto-import): its channel runs out and is re-opened once auto-import is on.
 */
export function needsRenewal(ref: ExternalDocModel, nowMs: number): boolean {
  return ref.autoImport && !ref.upstreamGone && !ref.isArchived && ref.watchExpiresAt - nowMs < EXTDOC_RENEW_AHEAD_MS;
}

/** The requested return origin if it is exactly one of the allowed origins, else undefined. Never throws. */
export function returnOrigin(requested: string, allowed: string[]): string | undefined {
  try {
    if (new URL(requested).origin !== requested) return undefined;
  } catch {
    return undefined;
  }
  return allowed.includes(requested) ? requested : undefined;
}

/** File name of a snapshot: the Drive name, `.pdf` appended for an export, sanitised like an uploaded document. */
export function snapshotTitle(ref: ExternalDocModel, plan: ExportPlan): string {
  return sanitizeFileName(plan.kind === 'export' ? `${ref.title}.pdf` : ref.title);
}

/** The link owner's folder rights have gone (left the tenant, folder closed or made a learning room). */
export class FolderNotAllowedError extends Error {
  public constructor(message = 'folder no longer admits the link owner') {
    super(message);
    this.name = 'FolderNotAllowedError';
  }
}

/**
 * Server mirror of the rules' mayUploadInto (firestore.rules, keep in sync with mayUploadIntoFolder): the folder is
 * live, belongs to the person's tenant (or system) and admits them (members upload, or their own; no learning room).
 */
export function mayLinkInto(folder: FolderModel | undefined, who: { tenantId: string; personKey: string }): boolean {
  if (!folder || folder.isArchived || !who.tenantId) return false;
  const tenants = folder.tenants ?? [];
  if (!tenants.includes(who.tenantId) && !tenants.includes('system')) return false;
  return mayUploadIntoFolder(folder, { personKey: who.personKey } as UserModel);
}
