import { DrawingModel, effectiveEditRole, UserModel } from '@okr/shared-models';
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
