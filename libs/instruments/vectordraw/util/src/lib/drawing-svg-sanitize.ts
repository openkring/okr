const SVG_NS = 'http://www.w3.org/2000/svg';

/** Elements Fabric can turn into objects (or needs to resolve them); everything else is dropped. */
const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'image', 'use',
  'defs', 'symbol', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'style', 'title', 'desc', 'metadata',
]);
/** Containers that are removed but whose children stay (a link around a shape keeps the shape). */
const UNWRAP_ELEMENTS = new Set(['a', 'switch']);

/** Pseudo feature names reported in `dropped` besides element names. */
export const SVG_DROPPED_EVENT_HANDLERS = 'eventHandlers';
export const SVG_DROPPED_EXTERNAL_LINKS = 'externalLinks';
export const SVG_DROPPED_INVALID = 'invalid';

const RASTER_DATA_URL = /^data:image\/(png|jpe?g|gif|webp)[;,]/i;
const CSS_URL = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
const CSS_IMPORT = /@import[^;]*;?/gi;

export interface SanitizedSvg {
  svg: string;
  /** Names of removed features (element names, `eventHandlers`, `externalLinks`), each once. */
  dropped: string[];
}

/**
 * Prepares a foreign SVG for Fabric's `loadSVGFromString` (spec 1.239 §9.1, hostile input).
 * Keeps only elements Fabric understands, removes `on*` handlers, scripts, `foreignObject`, and every
 * reference that leaves the document: `href`/`xlink:href` and CSS `url()` are kept only for `#id`,
 * raster `data:image/…` and absolute URLs on one of `allowedOrigins`. `@import` in `<style>` is removed.
 * Anything that is not an SVG document gives `{ svg: '', dropped: ['invalid'] }`. Browser only (DOMParser).
 */
export function sanitizeSvgForImport(svg: string, allowedOrigins: string[] = []): SanitizedSvg {
  const invalid: SanitizedSvg = { svg: '', dropped: [SVG_DROPPED_INVALID] };
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  } catch {
    return invalid;
  }
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName('parsererror').length > 0) return invalid;
  if (root.namespaceURI !== SVG_NS || root.localName !== 'svg') return invalid;

  const dropped = new Set<string>();
  const isAllowedRef = (raw: string): boolean => {
    const ref = raw.trim();
    if (ref.startsWith('#')) return true;
    if (RASTER_DATA_URL.test(ref)) return true;
    try {
      const url = new URL(ref);
      return (url.protocol === 'https:' || url.protocol === 'http:') && allowedOrigins.includes(url.origin);
    } catch {
      return false;   // relative or malformed: would resolve against the app, never trusted
    }
  };
  const cleanCss = (css: string): string => {
    let out = css.replace(CSS_IMPORT, () => {
      dropped.add(SVG_DROPPED_EXTERNAL_LINKS);
      return '';
    });
    out = out.replace(CSS_URL, (match: string, _q: string, ref: string) => {
      if (isAllowedRef(ref)) return match;
      dropped.add(SVG_DROPPED_EXTERNAL_LINKS);
      return 'none';
    });
    return out;
  };
  const cleanAttributes = (el: Element): void => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.localName.toLowerCase();
      const value = attr.value;
      if (name.startsWith('on')) {
        el.removeAttributeNode(attr);
        dropped.add(SVG_DROPPED_EVENT_HANDLERS);
      } else if (name === 'href' || /javascript:/i.test(value)) {
        if (name === 'href' && isAllowedRef(value)) continue;
        el.removeAttributeNode(attr);
        dropped.add(SVG_DROPPED_EXTERNAL_LINKS);
      } else if (/url\(/i.test(value)) {
        const cleaned = cleanCss(value);
        if (cleaned !== value) attr.value = cleaned;
      }
    }
  };
  const walk = (parent: Element): void => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === 7 || child.nodeType === 8) {   // processing instruction, comment
        parent.removeChild(child);
        continue;
      }
      if (child.nodeType !== 1) {
        if (parent.localName === 'style' && child.nodeValue) child.nodeValue = cleanCss(child.nodeValue);
        continue;
      }
      const el = child as Element;
      const known = el.namespaceURI === SVG_NS;
      if (known && UNWRAP_ELEMENTS.has(el.localName)) {
        cleanAttributes(el);   // reports a dangerous link before the element goes
        walk(el);
        while (el.firstChild) parent.insertBefore(el.firstChild, el);
        parent.removeChild(el);
        continue;
      }
      if (!known || !ALLOWED_ELEMENTS.has(el.localName)) {
        dropped.add(el.localName);
        parent.removeChild(el);
        continue;
      }
      cleanAttributes(el);
      walk(el);
    }
  };
  cleanAttributes(root);
  walk(root);
  return { svg: new XMLSerializer().serializeToString(root), dropped: Array.from(dropped) };
}
