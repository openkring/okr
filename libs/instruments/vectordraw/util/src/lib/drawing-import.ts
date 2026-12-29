import { DRAWING_FILE_EXTENSION, DrawingDocument } from './drawing-document';

/**
 * Import and export helpers of the drawing editor (spec 1.239 §9). Pure — no Fabric, no DOM, no Angular — so the
 * decisions of the import flow are unit-tested here; the editor only wires them to the picker, upload and canvas.
 */

/** What an imported file is: an SVG, an editable drawing (`.okrdraw.json`), a picture, or something else. */
export type DrawingImportKind = 'svg' | 'native' | 'raster' | 'unsupported';

/** Pictures the canvas can show directly (no HEIC/TIFF: a browser cannot draw those). */
export const RASTER_IMPORT_MIMETYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
/** Everything the import picker offers: pictures, SVG and editable drawings (bare extensions for the web dialog). */
export const DRAWING_IMPORT_MIMETYPES = [...RASTER_IMPORT_MIMETYPES, 'image/svg+xml', 'application/json', '.svg', '.json'] as const;

/** What the SVG sanitiser always removes (spec 1.239 §9.1 security). */
export const FORBIDDEN_SVG_FEATURES = ['script', 'foreignObject', 'on*', 'external href'] as const;

const MB = 1024 * 1024;
/**
 * Largest file per kind. SVG and drawings are parsed in the browser in one go — far beyond 10 MB the editor freezes
 * (and no hand-made drawing gets that big). Pictures are uploaded as they are; Storage takes up to 100 MB.
 */
export const MAX_IMPORT_BYTES: Record<Exclude<DrawingImportKind, 'unsupported'>, number> = {
  svg: 10 * MB,
  native: 10 * MB,
  raster: 20 * MB,
};

const RASTER_EXTENSION = /\.(png|jpe?g|webp|gif)$/;

/** Classifies a picked, pasted or dropped file by its name and (when the browser knows it) its type. */
export function classifyImport(file: { name: string; type: string }): DrawingImportKind {
  const name = (file.name ?? '').toLowerCase().trim();
  const type = (file.type ?? '').toLowerCase();
  if (type === 'image/svg+xml' || name.endsWith('.svg')) return 'svg';
  if (type === 'application/json' || name.endsWith('.json')) return 'native';
  if ((RASTER_IMPORT_MIMETYPES as readonly string[]).includes(type) || RASTER_EXTENSION.test(name)) return 'raster';
  return 'unsupported';
}

/** Whether a file of this kind is too large to import (see `MAX_IMPORT_BYTES`). */
export function importTooLarge(file: { size: number }, kind: Exclude<DrawingImportKind, 'unsupported'>): boolean {
  return file.size > MAX_IMPORT_BYTES[kind];
}

/** Keys whose string value is an image reference: an image's `src`, a pattern fill's `source`. */
const IMAGE_REF_KEYS = new Set(['src', 'source']);
const DATA_URL = /^\s*data:/i;

/**
 * Finds every `data:` URL a document references (images, also in groups, clip paths and pattern fills), each once in
 * document order — they must be uploaded before a version is written (images are stored as URLs, never base64).
 * @returns a deep copy of the document (the input is never changed) and the data URLs
 */
export function stripDataUrls(doc: DrawingDocument): { doc: DrawingDocument; dataUrls: string[] } {
  const found = new Set<string>();
  const copy = mapImageRefs(doc, (url) => {
    if (DATA_URL.test(url)) found.add(url);
    return url;
  }) as DrawingDocument;
  return { doc: copy, dataUrls: Array.from(found) };
}

/**
 * Replaces each data URL by its uploaded URL. Throws when a data URL has no replacement: a version must never be
 * written with base64 images in it.
 */
export function replaceDataUrls(doc: DrawingDocument, uploaded: Record<string, string>): DrawingDocument {
  return mapImageRefs(doc, (url) => {
    if (!DATA_URL.test(url)) return url;
    const replacement = Object.prototype.hasOwnProperty.call(uploaded, url) ? uploaded[url] : undefined;
    if (!replacement) throw new Error('drawing image not uploaded');
    return replacement;
  }) as DrawingDocument;
}

/** The same replacement in SVG markup (a data URL holds only XML-safe characters, so the text is matched verbatim). */
export function replaceDataUrlsInSvg(svg: string, uploaded: Record<string, string>): string {
  return Object.entries(uploaded).reduce((s, [from, to]) => s.split(from).join(to), svg);
}

function mapImageRefs(value: unknown, map: (url: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => mapImageRefs(v, map));
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = IMAGE_REF_KEYS.has(key) && typeof v === 'string' ? map(v) : mapImageRefs(v, map);
  }
  return out;
}

/** Groups of dropped content, in the order the import message names them. */
export const DROPPED_FEATURES = ['scripts', 'embedded', 'links', 'effects', 'images', 'other'] as const;
export type DroppedFeature = (typeof DROPPED_FEATURES)[number];

const FEATURE_OF: Record<string, DroppedFeature> = {
  script: 'scripts',
  eventHandlers: 'scripts',
  foreignObject: 'embedded',
  iframe: 'embedded',
  object: 'embedded',
  embed: 'embedded',
  video: 'embedded',
  audio: 'embedded',
  canvas: 'embedded',
  externalLinks: 'links',
  filter: 'effects',
  filters: 'effects',
  mask: 'effects',
  pattern: 'effects',
  marker: 'effects',
  animate: 'effects',
  animateMotion: 'effects',
  animateTransform: 'effects',
  set: 'effects',
  styles: 'effects',
  image: 'images',
  src: 'images',
};
/** Invisible or reported otherwise: element ids, metadata, and `invalid` (the file could not be read at all). */
const NOT_REPORTED = new Set(['ids', 'metadata', 'invalid']);

/**
 * Turns the raw names the sanitisers report (`sanitizeSvgForImport`, `sanitizeDrawingDocument`) into the groups the
 * import message names in plain words — each once, in the order of `DROPPED_FEATURES`.
 */
export function droppedFeatures(dropped: readonly string[]): DroppedFeature[] {
  const groups = new Set<DroppedFeature>();
  for (const name of dropped) {
    if (NOT_REPORTED.has(name)) continue;
    const known = Object.prototype.hasOwnProperty.call(FEATURE_OF, name) ? FEATURE_OF[name] : undefined;
    groups.add(known ?? (/^fe[A-Z]/.test(name) ? 'effects' : 'other'));
  }
  return DROPPED_FEATURES.filter((f) => groups.has(f));
}

export type DrawingExportFormat = 'svg' | 'native' | 'png' | 'pdf';
const FILE_EXTENSION: Record<DrawingExportFormat, string> = { svg: '.svg', native: DRAWING_FILE_EXTENSION, png: '.png', pdf: '.pdf' };
// eslint-disable-next-line no-control-regex -- control characters are exactly what a file name must not contain
const UNSAFE_FILE_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

/** Download name of a drawing in one format: the drawing's name without characters a file system rejects. */
export function drawingFileName(name: string, format: DrawingExportFormat): string {
  const base = (name ?? '').replace(UNSAFE_FILE_CHARS, '_').trim().substring(0, 100) || 'drawing';
  return base + FILE_EXTENSION[format];
}
