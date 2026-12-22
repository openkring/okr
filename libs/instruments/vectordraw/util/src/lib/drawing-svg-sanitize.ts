const SVG_NS = 'http://www.w3.org/2000/svg';

/** Elements Fabric can turn into objects (or needs to resolve them); everything else is dropped. */
const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'image', 'use',
  'defs', 'symbol', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'style', 'title', 'desc',
]);
/**
 * Removed silently (not reported in `dropped`): `<metadata>` carries nothing visible, and the native document is
 * re-embedded after sanitising by the DOM-based `toSvgWithMetadata` — a foreign `metadata#okr-drawing` must never survive.
 */
const SILENT_DROP_ELEMENTS = new Set(['metadata']);
/** Containers that are removed but whose children stay (a link around a shape keeps the shape). */
const UNWRAP_ELEMENTS = new Set(['a', 'switch']);

/** Pseudo feature names reported in `dropped` besides element names. */
export const SVG_DROPPED_EVENT_HANDLERS = 'eventHandlers';
export const SVG_DROPPED_EXTERNAL_LINKS = 'externalLinks';
export const SVG_DROPPED_INVALID = 'invalid';
export const SVG_DROPPED_IDS = 'ids';
export const SVG_DROPPED_STYLES = 'styles';

const RASTER_DATA_URL = /^data:image\/(png|jpe?g|gif|webp)[;,]/i;
const CSS_URL = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
const CSS_COMMENT = /\/\*[\s\S]*?(\*\/|$)/g;
const SAFE_ID = /^[A-Za-z_][\w.-]*$/;
const SAFE_SELECTOR = /^[\w\s.#,>*:+~-]+$/;
const UNSAFE_CSS_VALUE = /[<>"\\{}]|expression\s*\(|javascript:|@|url\([^)]*'/i;
const CSS_FUNCTION = /([a-z_-][\w-]*)\s*\(/gi;
const CSS_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'url']);
/** Only for the `transform` property / attribute. */
const TRANSFORM_FUNCTIONS = new Set(['matrix', 'translate', 'scale', 'rotate', 'skewx', 'skewy']);
/** True when every `name(` in `value` is an allowed function (colour functions, url(), and transforms for `transform`). */
function onlyKnownFunctions(value: string, prop: string): boolean {
  for (const m of value.matchAll(CSS_FUNCTION)) {
    const name = m[1].toLowerCase();
    if (!CSS_FUNCTIONS.has(name) && !(prop === 'transform' && TRANSFORM_FUNCTIONS.has(name))) return false;
  }
  return true;
}
/** CSS properties kept in `style` attributes and `<style>` rules; everything else is dropped. */
const CSS_PROPERTIES = new Set([
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity', 'opacity', 'font', 'font-family', 'font-size', 'font-style',
  'font-weight', 'font-variant', 'text-anchor', 'text-decoration', 'letter-spacing', 'white-space', 'dominant-baseline',
  'transform', 'display', 'visibility', 'stop-color', 'stop-opacity', 'clip-path', 'clip-rule', 'paint-order',
  'vector-effect', 'mix-blend-mode', 'color',
]);

export interface SanitizedSvg {
  svg: string;
  /** Names of removed features (element names, `eventHandlers`, `externalLinks`), each once. */
  dropped: string[];
}

/**
 * Prepares a foreign SVG for Fabric's `loadSVGFromString` (spec 1.239 §9.1, hostile input).
 * Keeps only elements Fabric understands, removes `on*` handlers, scripts, `foreignObject`, and every
 * reference that leaves the document: `href`/`xlink:href` are kept only for `#id`, raster `data:image/…` and
 * absolute URLs on one of `allowedOrigins`; CSS `url()` only for `#id`. `style` attributes and `<style>` rules keep
 * allow-listed properties only (comments, at-rules and `@import` go); `id` must match `[A-Za-z_][\w.-]*`.
 * Also the single choke point for EXPORT: Fabric writes ids and font names into its SVG unescaped.
 * `<metadata>` is removed and CDATA sections become plain text (escaped on serialisation), so no later step can be
 * fooled by markup hidden in CDATA (S11).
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
  /** A CSS value: `url()` only to `#id` (else `none`); undefined when the value is unsafe as a whole. */
  const cleanCssValue = (value: string, prop: string): string | undefined => {
    if (UNSAFE_CSS_VALUE.test(value) || !onlyKnownFunctions(value, prop)) return undefined;
    const out = value.replace(CSS_URL, (match: string, _q: string, ref: string) => {
      if (ref.trim().startsWith('#') && SAFE_ID.test(ref.trim().slice(1))) return match;
      dropped.add(SVG_DROPPED_EXTERNAL_LINKS);
      return 'none';
    });
    return UNSAFE_CSS_VALUE.test(out) ? undefined : out;
  };
  /** `prop: value; …` → only allow-listed properties with safe values. */
  const cleanDeclarations = (css: string): string => {
    const kept: string[] = [];
    for (const decl of css.replace(CSS_COMMENT, '').split(';')) {
      const at = decl.indexOf(':');
      if (at < 0) continue;
      const prop = decl.slice(0, at).trim().toLowerCase();
      const value = cleanCssValue(decl.slice(at + 1).trim(), prop);
      if (CSS_PROPERTIES.has(prop) && value !== undefined && value !== '') kept.push(`${prop}: ${value}`);
      else dropped.add(/url\(|href|import/i.test(decl) ? SVG_DROPPED_EXTERNAL_LINKS : SVG_DROPPED_STYLES);
    }
    return kept.join('; ');
  };
  /** A `<style>` sheet → plain `selector { declarations }` rules only; at-rules (@import, @font-face …) are dropped. */
  const cleanStyleSheet = (css: string): string => {
    const text = css.replace(CSS_COMMENT, '').replace(/@[^{};]*;/g, (stmt: string) => {   // @import, @charset, @namespace
      dropped.add(/@import|url\(/i.test(stmt) ? SVG_DROPPED_EXTERNAL_LINKS : SVG_DROPPED_STYLES);
      return '';
    });
    const rules: string[] = [];
    const rule = /([^{}]*)\{([^{}]*)\}/g;
    let rest = text;
    for (let m = rule.exec(text); m; m = rule.exec(text)) {
      rest = rest.replace(m[0], '');
      const selector = m[1].trim();
      if (!selector || selector.includes('@') || !SAFE_SELECTOR.test(selector)) {
        dropped.add(/@import|url\(/i.test(m[0]) ? SVG_DROPPED_EXTERNAL_LINKS : SVG_DROPPED_STYLES);
        continue;
      }
      const body = cleanDeclarations(m[2]);
      if (body) rules.push(`${selector} { ${body} }`);
    }
    if (rest.trim()) dropped.add(/@import|url\(/i.test(rest) ? SVG_DROPPED_EXTERNAL_LINKS : SVG_DROPPED_STYLES);
    return rules.join('\n');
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
      } else if (name === 'id') {
        if (!SAFE_ID.test(value)) {
          el.removeAttributeNode(attr);
          dropped.add(SVG_DROPPED_IDS);
        }
      } else if (name === 'style') {
        const cleaned = cleanDeclarations(value);
        if (cleaned) attr.value = cleaned;
        else el.removeAttributeNode(attr);
      } else if (/url\(|[<>]/i.test(value)) {
        const cleaned = cleanCssValue(value, name);
        if (cleaned === undefined) {
          el.removeAttributeNode(attr);
          dropped.add(SVG_DROPPED_STYLES);
        } else if (cleaned !== value) attr.value = cleaned;
      }
    }
  };
  const walk = (parent: Element): void => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === 7 || child.nodeType === 8) {   // processing instruction, comment
        parent.removeChild(child);
        continue;
      }
      if (child.nodeType === 4) {   // CDATA → text node, so `<` is escaped when serialised
        parent.replaceChild(doc.createTextNode(child.nodeValue ?? ''), child);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      const known = el.namespaceURI === SVG_NS;
      if (known && SILENT_DROP_ELEMENTS.has(el.localName)) {
        parent.removeChild(el);
        continue;
      }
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
      if (el.localName === 'style') {
        const sheet = cleanStyleSheet(el.textContent ?? '');
        el.textContent = sheet;   // also drops any nested markup
        continue;
      }
      walk(el);
    }
  };
  cleanAttributes(root);
  walk(root);
  return { svg: new XMLSerializer().serializeToString(root), dropped: Array.from(dropped) };
}
