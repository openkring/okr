import { CategoryListModel, DrawingModel, effectiveEditRole, RoleName, UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';

import { DrawingDocument, drawingPayload } from './drawing-document';

/** A version is written at the latest after this much active editing (spec 1.239 §6). */
export const VERSION_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Local, unsaved state of a drawing (IndexedDB, spec 1.239 §6/§12): survives a reload or a lost connection.
 * One per drawing and user; replaced on every autosave, removed after a version was written.
 */
export interface DrawingDraft {
  drawingKey: string;
  userKey: string;            // personKey of the editor
  savedAt: string;            // ISO timestamp of the autosave
  baseDocumentKey: string;    // the version the edits started from
  content: DrawingDocument;
}

/** IndexedDB key of a draft. */
export function drawingDraftKey(drawingKey: string, userKey: string): string {
  return `${drawingKey}|${userKey}`;
}

/** Who may see a drawing: its `roleNeeded` (absent on a legacy doc = 'registered'). Hides, it does not protect. */
export function canViewDrawing(drawing: DrawingModel | undefined, currentUser: UserModel | undefined): boolean {
  if (!drawing || !currentUser) return false;
  return hasRole(drawing.roleNeeded ?? 'registered', currentUser);
}

/** Who may change a drawing: its `editRoleNeeded` (absent = 'contentAdmin', see `effectiveEditRole`). */
export function canEditDrawing(drawing: DrawingModel | undefined, currentUser: UserModel | undefined): boolean {
  if (!drawing || !currentUser) return false;
  return hasRole(effectiveEditRole(drawing), currentUser);
}

/** Roles that open a drawing to everyone, logged in or not ('none' is the legacy spelling of 'public'). */
const PUBLIC_DRAWING_ROLES: ReadonlySet<string> = new Set(['', 'none', 'public', 'anonymous']);

/** Whether a role opens a drawing to everyone (absent counts as open: nothing restricts it). */
export function isPublicDrawingRole(role: string | undefined): boolean {
  return PUBLIC_DRAWING_ROLES.has(role ?? '');
}

/**
 * Whether the user may give a drawing this role (spec 1.239 R5; the rules deny the rest):
 * - `view` (roleNeeded): a public role only for a content manager — publishing is their decision;
 * - `edit` (editRoleNeeded): only a role the user holds, never a public one (editing needs a login).
 */
export function mayAssignDrawingRole(role: string | undefined, kind: 'view' | 'edit', currentUser: UserModel | undefined): boolean {
  if (!currentUser) return false;
  if (kind === 'edit') return !isPublicDrawingRole(role) && hasRole(role as RoleName, currentUser);
  return !isPublicDrawingRole(role) || hasRole('contentAdmin', currentUser);
}

/**
 * The `roles` category reduced to what the user may assign (see `mayAssignDrawingRole`). `keep` (the value the
 * drawing has now) always stays, so an existing drawing still shows its role. Returns a copy; undefined stays undefined.
 */
export function drawingRoleOptions(
  roles: CategoryListModel | undefined, kind: 'view' | 'edit', currentUser: UserModel | undefined, keep?: string,
): CategoryListModel | undefined {
  if (!roles) return undefined;
  const items = roles.items.filter((item) => item.name === keep || mayAssignDrawingRole(item.name, kind, currentUser));
  return { ...roles, items };
}

/**
 * Whether the user could read a drawing with this `roleNeeded` — mirrors the `drawings` read rule:
 * a public role, the role itself, or content manager rights (contentAdmin / privileged).
 */
export function mayViewDrawingRole(role: string | undefined, currentUser: UserModel | undefined): boolean {
  if (isPublicDrawingRole(role)) return true;
  if (!currentUser) return false;
  return hasRole(role as RoleName, currentUser) || hasRole('contentAdmin', currentUser) || hasRole('privileged', currentUser);
}

/**
 * Whether the user may create a drawing that takes over these rights (the picker's «Neue Zeichnung»): may assign
 * both roles, and could read the new drawing afterwards (R23 — never create a drawing the author cannot open).
 */
export function mayCreateDrawing(inherit: { roleNeeded: string; editRoleNeeded: string }, currentUser: UserModel | undefined): boolean {
  return mayAssignDrawingRole(inherit.roleNeeded, 'view', currentUser)
    && mayAssignDrawingRole(inherit.editRoleNeeded, 'edit', currentUser)
    && mayViewDrawingRole(inherit.roleNeeded, currentUser);
}

/**
 * Whether the canvas content needs a new version.
 * @param doc the flushed canvas content; undefined while the canvas loads — then never write
 * @param lastPayload `drawingPayload` of the last written (or loaded) version; undefined when none
 */
export function shouldWriteVersion(doc: DrawingDocument | undefined, lastPayload: string | undefined): boolean {
  if (!doc) return false;
  return drawingPayload(doc) !== lastPayload;
}

/**
 * Whether the periodic version is due.
 * @param unsavedSince epoch ms of the first change after the last written version; undefined when nothing is unsaved
 */
export function isVersionDue(unsavedSince: number | undefined, now: number, interval = VERSION_INTERVAL_MS): boolean {
  if (unsavedSince === undefined) return false;
  return now - unsavedSince >= interval;
}

/**
 * Whether to offer restoring a local draft when the editor opens: it belongs to this drawing, it is newer than
 * the last saved version (nobody saved since) and its content differs from that version.
 * @param currentPayload `drawingPayload` of the version the editor opened
 */
export function shouldOfferDraft(draft: DrawingDraft | undefined, drawing: DrawingModel, currentPayload: string): boolean {
  if (!draft || draft.drawingKey !== drawing.okey) return false;
  if ((drawing.updatedAt ?? '') !== '' && draft.savedAt <= drawing.updatedAt) return false;
  return drawingPayload(draft.content) !== currentPayload;
}
