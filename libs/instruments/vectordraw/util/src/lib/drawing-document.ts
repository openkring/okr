/** Native, editable format of a vector drawing (spec 1.239 §5). Pure data — no fabric, no Angular. */
export interface DrawingDocument {
  format: 'okr-drawing';
  version: number;
  width: number;
  height: number;
  background: string;
  fabric: { version: string; objects: unknown[] };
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
  return raw as DrawingDocument;
}
