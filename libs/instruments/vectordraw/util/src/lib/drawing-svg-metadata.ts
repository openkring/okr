import { DrawingDocument, migrateDrawingDocument } from './drawing-document';

const METADATA_ID = 'okr-drawing';

/** Parses `svg` as XML; undefined on a parse error or when the root is not an `<svg>`. DOMParser is touched only here, never at module load. */
function parseSvg(svg: string): Document | undefined {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  if (parsed.getElementsByTagName('parsererror').length > 0) return undefined;
  const root = parsed.documentElement;
  return root && root.localName === 'svg' ? parsed : undefined;
}

/** Every `<metadata id="okr-drawing">` in the document, in any namespace. */
function nativeMetadata(doc: Document): Element[] {
  return Array.from(doc.getElementsByTagNameNS('*', 'metadata')).filter((m) => m.getAttribute('id') === METADATA_ID);
}

/**
 * Embeds the native document as JSON text in `<metadata id="okr-drawing">`, the first child of `<svg>`.
 * DOM-based (S11): parses, removes every existing `metadata#okr-drawing`, sets the JSON via `textContent` and serialises
 * once — no regex editing of markup, so nothing hidden in CDATA or comments can be spliced into live markup.
 * Throws for anything that does not parse as an SVG document.
 */
export function toSvgWithMetadata(svg: string, doc: DrawingDocument): string {
  const parsed = parseSvg(svg);
  if (!parsed) throw new Error('not an svg');
  const root = parsed.documentElement;
  for (const old of nativeMetadata(parsed)) old.parentNode?.removeChild(old);
  const meta = parsed.createElementNS(root.namespaceURI, 'metadata');
  meta.setAttribute('id', METADATA_ID);
  meta.textContent = JSON.stringify(doc);
  root.insertBefore(meta, root.firstChild);
  return new XMLSerializer().serializeToString(root);   // root only: no doctype / prolog nodes
}

/** Reads the embedded document back (textContent of the first `metadata#okr-drawing`); undefined for anything missing, malformed or foreign. Never throws. */
export function readMetadataFromSvg(svg: string): DrawingDocument | undefined {
  try {
    if (typeof svg !== 'string' || !svg.includes(METADATA_ID)) return undefined;
    const parsed = parseSvg(svg);
    const text = parsed ? nativeMetadata(parsed)[0]?.textContent : undefined;
    if (!text) return undefined;
    return migrateDrawingDocument(JSON.parse(text));
  } catch {
    return undefined;
  }
}
