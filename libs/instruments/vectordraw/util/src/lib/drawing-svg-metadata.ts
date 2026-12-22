import { DrawingDocument, migrateDrawingDocument } from './drawing-document';

const METADATA_ID = 'okr-drawing';
const EXISTING_METADATA = /<metadata\s+id="okr-drawing"[^>]*>[\s\S]*?<\/metadata>/g;
const SVG_OPEN_TAG = /<svg\b[^>]*>/;

const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Embeds the native document as XML-escaped JSON in `<metadata id="okr-drawing">`, right after the opening `<svg>` tag. */
export function toSvgWithMetadata(svg: string, doc: DrawingDocument): string {
  const clean = svg.replace(EXISTING_METADATA, '');
  const open = SVG_OPEN_TAG.exec(clean);
  if (!open || open[0].endsWith('/>')) throw new Error('not an svg');
  const at = open.index + open[0].length;
  const meta = `<metadata id="${METADATA_ID}">${escapeXml(JSON.stringify(doc))}</metadata>`;
  return clean.slice(0, at) + meta + clean.slice(at);
}

/** Reads the embedded document back; undefined for anything missing, malformed or foreign. Never throws. */
export function readMetadataFromSvg(svg: string): DrawingDocument | undefined {
  try {
    if (typeof svg !== 'string' || !svg.includes(METADATA_ID)) return undefined;
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (parsed.getElementsByTagName('parsererror').length > 0) return undefined;
    const metas = Array.from(parsed.getElementsByTagName('metadata'));
    const meta = metas.find((m) => m.getAttribute('id') === METADATA_ID);
    const text = meta?.textContent;
    if (!text) return undefined;
    return migrateDrawingDocument(JSON.parse(text));
  } catch {
    return undefined;
  }
}
