import type { DrawingModel } from '@okr/shared-models';
import { addIndexElement } from '@okr/shared-util-core';

/**
 * Identity of one STORED version file (ruling R9). A document's okey is the SHA-256 of its file and
 * documents are deduplicated by it, so without this two drawings with the same content (two blank ones)
 * would share one document, and restoring old content would hit the archived old document.
 * Optional: imported and exported files may lack it, and nothing may depend on it being present.
 */
export interface DrawingDocumentMeta {
  drawingKey: string;
  savedAt: string;      // ISO timestamp of the save
}

/** Native, editable format of a vector drawing (spec 1.239 §5). Pure data — no fabric, no Angular. */
export interface DrawingDocument {
  format: 'okr-drawing';
  version: number;
  width: number;
  height: number;
  background: string;
  fabric: { version: string; objects: unknown[] };
  meta?: DrawingDocumentMeta;
}

export const DRAWING_FORMAT = 'okr-drawing';
export const DRAWING_FORMAT_VERSION = 1;
export const DRAWING_FILE_EXTENSION = '.okrdraw.json';
export const DRAWING_FILE_MIMETYPE = 'application/json';

export function createEmptyDrawingDocument(width = 1600, height = 900): DrawingDocument {
  return {
    format: DRAWING_FORMAT,
    version: DRAWING_FORMAT_VERSION,
    width,
    height,
    background: '#ffffff',
    fabric: { version: '', objects: [] },
  };
}

const NOT_A_DRAWING = 'not an okr drawing';

/**
 * Validates raw JSON and upgrades older format versions to the current one (none yet — identity for 1).
 * Throws `Error('not an okr drawing')` for anything that is not a drawing document.
 */
export function migrateDrawingDocument(raw: unknown): DrawingDocument {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(NOT_A_DRAWING);
  const r = raw as Record<string, unknown>;
  if (r['format'] !== DRAWING_FORMAT) throw new Error(NOT_A_DRAWING);
  const fabric = r['fabric'] as Record<string, unknown> | null | undefined;
  if (
    typeof r['version'] !== 'number' ||
    typeof r['width'] !== 'number' ||
    typeof r['height'] !== 'number' ||
    typeof r['background'] !== 'string' ||
    typeof fabric !== 'object' ||
    fabric === null ||
    !Array.isArray(fabric['objects'])
  ) {
    throw new Error(NOT_A_DRAWING);
  }
  // Future: if (r.version < 2) { ...upgrade... }
  if ('meta' in r && !isDrawingMeta(r['meta'])) {
    const rest = { ...r };
    delete rest['meta'];
    return rest as unknown as DrawingDocument;
  }
  return raw as DrawingDocument;
}

function isDrawingMeta(meta: unknown): meta is DrawingDocumentMeta {
  if (typeof meta !== 'object' || meta === null) return false;
  const m = meta as Record<string, unknown>;
  return typeof m['drawingKey'] === 'string' && typeof m['savedAt'] === 'string';
}

/**
 * The drawing's CONTENT as a canonical string: without `meta`, object keys sorted, array order kept
 * (z-order). Two documents with equal payloads are the same drawing — this, not the document okey,
 * decides whether a save makes a new version.
 */
export function drawingPayload(doc: DrawingDocument): string {
  const content: Partial<DrawingDocument> = { ...doc };
  delete content.meta;
  return JSON.stringify(sortKeys(content));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  const obj = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, sortKeys(obj[k])]));
}

/** Search index of a drawing. */
export function getDrawingIndex(drawing: DrawingModel): string {
  return addIndexElement('', 'n', drawing.name);
}
