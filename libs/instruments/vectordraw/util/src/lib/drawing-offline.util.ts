import { drawingVersionPathPrefix } from './drawing-paths';

/*
 * Offline viewing of a drawing (spec 1.239 §12): when the editor may fall back to the copy of a pinned drawings
 * folder, whether that copy belongs to the drawing, and what to do once the connection is back. Pure, DOM-free.
 */

/** `DocumentModel.type` of a drawing version (`DRAWING_DOCUMENT_TYPE` in the data-access lib). */
const DRAWING_TYPE = 'drawing';

/** fetch's network-failure messages (Chrome, Safari, Firefox): a TypeError with another message is a bug, not the net. */
const NETWORK_MESSAGE = /failed to fetch|load failed|networkerror|network request failed/i;

/**
 * Whether a failed load is a connectivity failure — the only case the offline copy may stand in for the server.
 * A denial, a missing or invalid version, an HTTP error or a programming error never is (while online).
 * @param online `navigator.onLine` at the time of the failure
 */
export function isConnectivityFailure(error: unknown, online: boolean): boolean {
  if (!online) return true;
  if (error instanceof TypeError) return NETWORK_MESSAGE.test(error.message);
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return code === 'unavailable' || code === 'firestore/unavailable';
}

/** The stored files of an offline copy, as the offline index recorded them (storage paths they were downloaded from). */
export interface DrawingCopyFiles {
  type: string | undefined;
  svgPath: string | undefined;
  nativePath: string | undefined;
}

/** Whether an offline copy is a version of this drawing: drawing type, and both files under its version path prefix. */
export function isOwnVersionCopy(copy: DrawingCopyFiles, tenantId: string, drawingKey: string): boolean {
  if (copy.type !== DRAWING_TYPE || !tenantId || !drawingKey) return false;
  const prefix = drawingVersionPathPrefix(tenantId, drawingKey);
  return !!copy.svgPath?.startsWith(prefix) && !!copy.nativePath?.startsWith(prefix);
}

export type DrawingReconnectStep = 'stay' | 'enable' | 'reload';

/**
 * What the editor does with content loaded from the offline copy once it is online again — always decided on the
 * pointer the SERVER has (never the cached drawing stream):
 * - the server still points at the copy's version: `enable` editing (a version key is its content hash, so the copy
 *   IS that version);
 * - the server moved on (or has no version): `reload` that server version — unsaved changes go to the local draft
 *   first and the load offers it as for any draft (`shouldOfferDraft`);
 * - the server could not be asked (`serverDocumentKey` undefined): `stay` read-only.
 * @param serverDocumentKey the drawing's `documentKey` as the server has it ('' = no version yet)
 */
export function reconnectStep(o: { copyKey: string; serverDocumentKey: string | undefined }): DrawingReconnectStep {
  if (o.serverDocumentKey === undefined) return 'stay';
  return o.serverDocumentKey === o.copyKey ? 'enable' : 'reload';
}

/**
 * R24: whether a save would replace a version the editor never loaded. `baseKey` is the version the editor's content
 * is based on ('' = the drawing had none); undefined = no check (callers outside the editor). A save only ever
 * follows the version it was based on — anything else (an offline copy, a cached snapshot, another device saving in
 * between) writes nothing and the edits go to the draft.
 * @param serverDocumentKey the drawing's `documentKey` read from the server (inside the save transaction)
 */
export function isStaleDrawingBase(serverDocumentKey: string | undefined, baseKey: string | undefined): boolean {
  return baseKey !== undefined && (serverDocumentKey ?? '') !== baseKey;
}
