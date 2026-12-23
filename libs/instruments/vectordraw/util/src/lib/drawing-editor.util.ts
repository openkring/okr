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

/** What to do with a local draft when the editor has loaded a version. */
export type DraftOffer = 'none' | 'same-base' | 'other-base';

/**
 * Whether to offer restoring a local draft when the editor opens — decided by keys and content, never by clocks
 * (the draft's time is this device's clock, the drawing's another device's):
 * - `none`: no draft, a draft of another drawing, or one whose content equals the loaded version (nothing to lose);
 * - `same-base`: edits on the very version that was loaded;
 * - `other-base`: edits on another version (an offline copy, a stale save, another device saved since) — offered
 *   too, with a hint that taking them replaces the newer version (which stays in the history).
 * A draft with content is never dropped without the user choosing.
 * @param loadedKey the version the editor loaded ('' = the drawing has none)
 * @param loadedPayload `drawingPayload` of that version
 */
export function draftOffer(draft: DrawingDraft | undefined, drawingKey: string, loadedKey: string, loadedPayload: string): DraftOffer {
  if (!draft || draft.drawingKey !== drawingKey) return 'none';
  if (drawingPayload(draft.content) === loadedPayload) return 'none';
  return (draft.baseDocumentKey ?? '') === loadedKey ? 'same-base' : 'other-base';
}
