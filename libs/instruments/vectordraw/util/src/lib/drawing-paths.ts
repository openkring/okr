import { DocumentModelName } from '@okr/shared-models';

/*
 * Storage paths of a drawing's version files (spec 1.239 §6). Pure and DOM-free: the client (`DrawingFileService`, the
 * vector section) and the PDF mode of `generateDocument` derive the current SVG with the same rule.
 */

/** Storage path prefix of every version file of one drawing (`<prefix><ISO>.okrdraw.json|.svg|.png`). */
export function drawingVersionPathPrefix(tenantId: string, drawingKey: string): string {
  return `tenant/${tenantId}/${DocumentModelName}/${drawingKey}-`;
}

/** Storage path of one version's files without extension: the prefix plus the save time, `:` and `.` made `-`. */
export function drawingVersionBasePath(tenantId: string, drawingKey: string, savedAt: string): string {
  return drawingVersionPathPrefix(tenantId, drawingKey) + savedAt.replace(/[:.]/g, '-');
}

/**
 * Storage path of the SVG rendition of the version saved at `savedAt`. A drawing's `updatedAt` is that time of its
 * current version (`commitVersion` writes both in one transaction), so `drawingSvgPath(tid, d.okey, d.updatedAt)` finds
 * the current SVG without reading the version record — which a visitor without an account may not read (spec 1.239 §11.3).
 */
export function drawingSvgPath(tenantId: string, drawingKey: string, savedAt: string): string {
  return drawingVersionBasePath(tenantId, drawingKey, savedAt) + '.svg';
}
