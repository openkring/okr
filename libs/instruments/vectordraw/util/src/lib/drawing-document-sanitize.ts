import { DrawingDocument } from './drawing-document';

/**
 * Allow-list sanitiser for a native drawing document (spec 1.239 §9.1, hostile input). Any tenant member
 * may write a version file (open drawings folder), so a stored or imported document is untrusted: it is
 * cleaned before Fabric sees it. Pure — no Fabric, no DOM.
 */

/** Ids Fabric writes verbatim into exported SVG markup. */
export const SAFE_ID = /^[A-Za-z_][\w.-]*$/;
/** Strict CSS colour: hex, rgb[a](), hsl[a]() with plain numbers, a keyword. */
export const SAFE_COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\(\s*[\d.%\s,/deg+-]+\)|[a-z]{3,30})$/i;
const UNSAFE_FONT_CHARS = /[<>"'&\\;{}]/;
const RASTER_DATA_URL = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]*$/i;
const MAX_DEPTH = 32;

type Check = (value: unknown, ctx: Ctx) => { ok: true; value: unknown } | { ok: false };
interface Ctx { origins: string[]; dropped: Set<string>; depth: number }

const ok = (value: unknown) => ({ ok: true as const, value });
const fail = { ok: false as const };

const num: Check = (v) => (typeof v === 'number' && Number.isFinite(v) ? ok(v) : fail);
const bool: Check = (v) => (typeof v === 'boolean' ? ok(v) : fail);
const oneOf = (...allowed: (string | null)[]): Check => (v) => (allowed.includes(v as string | null) ? ok(v) : fail);
const XML_INVALID_CHARS =
  // eslint-disable-next-line no-control-regex -- matching XML-invalid control characters is the point
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Removes characters XML 1.0 does not allow (C0 controls other than tab/LF/CR, U+FFFE/U+FFFF, lone surrogates).
 * One such character (e.g. U+000B from a Word paste) would otherwise make every SVG export unparseable.
 */
export function stripXmlInvalidChars(text: string): string {
  return text.replace(XML_INVALID_CHARS, '');
}

const plainText: Check = (v) => (typeof v === 'string' ? ok(stripXmlInvalidChars(v)) : fail);
const fontText: Check = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? ok(v) : fail;
  if (typeof v !== 'string') return fail;
  const text = stripXmlInvalidChars(v);
  return UNSAFE_FONT_CHARS.test(text) ? fail : ok(text);
};
const color: Check = (v) => (v === null || v === '' || (typeof v === 'string' && SAFE_COLOR.test(v.trim())) ? ok(v) : fail);
const numArray: Check = (v) => (v === null || (Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n))) ? ok(v) : fail);
const emptyList: Check = (v) => (Array.isArray(v) && v.length === 0 ? ok([]) : fail);
const id: Check = (v) => (typeof v === 'string' && SAFE_ID.test(v) ? ok(v) : fail);
const points: Check = (v) =>
  Array.isArray(v) && v.every((p) => isRecord(p) && Number.isFinite(p['x']) && Number.isFinite(p['y']))
    ? ok(v.map((p: Record<string, unknown>) => ({ x: p['x'], y: p['y'] })))
    : fail;
const path: Check = (v) =>
  Array.isArray(v) &&
  v.every((seg) => Array.isArray(seg) && typeof seg[0] === 'string' && /^[A-Za-z]$/.test(seg[0]) && seg.slice(1).every((n) => Number.isFinite(n)))
    ? ok(v)
    : fail;
const imageSrc: Check = (v, ctx) => (typeof v === 'string' && isAllowedImageUrl(v, ctx.origins) ? ok(v) : fail);

const shadow: Check = (v) => {
  if (v === null) return ok(v);
  if (!isRecord(v)) return fail;
  return cleanRecord(v, {
    type: oneOf('shadow'), color, blur: num, offsetX: num, offsetY: num, affectStroke: bool, nonScaling: bool,
  });
};
const colorStops: Check = (v) =>
  Array.isArray(v) && v.every((s) => isRecord(s) && Number.isFinite(s['offset']) && color(s['color'], undefined as never).ok)
    ? ok(v.map((s: Record<string, unknown>) => ({ offset: s['offset'], color: s['color'], ...(Number.isFinite(s['opacity']) ? { opacity: s['opacity'] } : {}) })))
    : fail;
/** fill / stroke: a colour, a gradient or a pattern. */
const paint: Check = (v, ctx) => {
  if (!isRecord(v)) return color(v, ctx);
  if (v['type'] === 'linear' || v['type'] === 'radial') {
    return cleanRecord(v, {
      type: oneOf('linear', 'radial'), coords: coords, colorStops, offsetX: num, offsetY: num,
      gradientUnits: oneOf('pixels', 'percentage'), gradientTransform: numArray,
    });
  }
  if (v['type'] === 'pattern') {
    if (!imageSrc(v['source'], ctx).ok) return fail;
    return cleanRecord(v, {
      type: oneOf('pattern'), source: imageSrc, repeat: oneOf('repeat', 'repeat-x', 'repeat-y', 'no-repeat'),
      offsetX: num, offsetY: num, crossOrigin: oneOf('anonymous', '', null), patternTransform: numArray,
    }, ctx);
  }
  return fail;
};
const coords: Check = (v) =>
  isRecord(v) && Object.values(v).every((n) => Number.isFinite(n)) ? ok({ ...v }) : fail;
const layoutManager: Check = (v) =>
  isRecord(v) && v['type'] === 'layoutManager' && typeof v['strategy'] === 'string' && /^[a-z-]+$/.test(v['strategy'])
    ? ok({ type: 'layoutManager', strategy: v['strategy'] })
    : fail;
const clipPath: Check = (v, ctx) => {
  const r = cleanObject(v, ctx);
  return r ? ok(r) : fail;
};
const objects: Check = (v, ctx) => (Array.isArray(v) ? ok(cleanObjects(v, ctx)) : fail);

const COMMON: Record<string, Check> = {
  version: plainText, originX: oneOf('left', 'center', 'right'), originY: oneOf('top', 'center', 'bottom'),
  left: num, top: num, width: num, height: num, fill: paint, stroke: paint, strokeWidth: num, strokeDashArray: numArray,
  strokeLineCap: oneOf('butt', 'round', 'square'), strokeDashOffset: num, strokeLineJoin: oneOf('bevel', 'round', 'miter'),
  strokeUniform: bool, strokeMiterLimit: num, scaleX: num, scaleY: num, angle: num, flipX: bool, flipY: bool, opacity: num,
  shadow, visible: bool, backgroundColor: color, fillRule: oneOf('nonzero', 'evenodd'), paintFirst: oneOf('fill', 'stroke'),
  globalCompositeOperation: oneOf('source-over', 'source-atop', 'source-in', 'source-out', 'destination-over', 'destination-atop',
    'destination-in', 'destination-out', 'lighter', 'copy', 'xor', 'multiply', 'screen', 'overlay', 'darken', 'lighten'),
  skewX: num, skewY: num, clipPath, inverted: bool, absolutePositioned: bool, id,
};
const charStyle: Check = (v) => {
  if (!isRecord(v)) return fail;
  return cleanRecord(v, {
    fill: color, stroke: color, strokeWidth: num, fontSize: num, fontWeight: fontText, fontFamily: fontText,
    fontStyle: oneOf('normal', 'italic', 'oblique', ''), underline: bool, overline: bool, linethrough: bool,
    textBackgroundColor: color, deltaY: num,
  });
};
const styles: Check = (v) =>
  Array.isArray(v) && v.every((s) => isRecord(s) && Number.isFinite(s['start']) && Number.isFinite(s['end']) && charStyle(s['style'], undefined as never).ok)
    ? ok(v.map((s: Record<string, unknown>) => ({ start: s['start'], end: s['end'], style: (charStyle(s['style'], undefined as never) as { value: unknown }).value })))
    : fail;
const TEXT: Record<string, Check> = {
  styles,
  text: plainText, fontSize: num, fontWeight: fontText, fontFamily: fontText, fontStyle: oneOf('normal', 'italic', 'oblique', ''),
  lineHeight: num, underline: bool, overline: bool, linethrough: bool, textAlign: oneOf('left', 'center', 'right', 'justify',
    'justify-left', 'justify-center', 'justify-right'), textBackgroundColor: color, charSpacing: num, direction: oneOf('ltr', 'rtl', 'inherit'),
  minWidth: num, splitByGrapheme: bool, pathStartOffset: num, pathSide: oneOf('left', 'right'), pathAlign: oneOf('baseline', 'center', 'ascender', 'descender'),
  textDecorationThickness: num, textDecorationColor: color,
};
/** Canonical Fabric class names, as Fabric 7 writes them and loadFromJSON looks them up (case-sensitive). */
const CANONICAL_TYPE: Record<string, string> = {
  rect: 'Rect', circle: 'Circle', ellipse: 'Ellipse', triangle: 'Triangle', line: 'Line', polyline: 'Polyline',
  polygon: 'Polygon', path: 'Path', text: 'Text', itext: 'IText', textbox: 'Textbox', image: 'Image', group: 'Group',
};
/** Known Fabric types (lower-cased `toObject().type`) and their extra properties. */
const TYPES: Record<string, Record<string, Check>> = {
  rect: { rx: num, ry: num },
  circle: { radius: num, startAngle: num, endAngle: num, counterClockwise: bool },
  ellipse: { rx: num, ry: num },
  triangle: {},
  line: { x1: num, y1: num, x2: num, y2: num },
  polyline: { points, exactBoundingBox: bool },
  polygon: { points, exactBoundingBox: bool },
  path: { path },
  text: TEXT,
  itext: TEXT,
  textbox: TEXT,
  // image filters are not offered by the editor: only an empty list passes
  image: { src: imageSrc, crossOrigin: oneOf('anonymous', 'use-credentials', '', null), cropX: num, cropY: num, filters: emptyList },
  group: { objects, layoutManager, subTargetCheck: bool, interactive: bool },
};

export interface SanitizedDrawingDocument {
  doc: DrawingDocument;
  /** Dropped object types (`type:<name>`) and properties (`<name>`), each once. */
  dropped: string[];
}

/** Cleans a (migrated) drawing document. `allowedOrigins`: http(s) origins image URLs may point to. */
export function sanitizeDrawingDocument(doc: DrawingDocument, allowedOrigins: string[] = []): SanitizedDrawingDocument {
  const ctx: Ctx = { origins: allowedOrigins, dropped: new Set(), depth: 0 };
  const size = (v: unknown, fallback: number, key: string): number => {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 100000) return v;
    ctx.dropped.add(key);
    return fallback;
  };
  const background = typeof doc.background === 'string' && SAFE_COLOR.test(doc.background.trim()) ? doc.background : '#ffffff';
  if (background !== doc.background) ctx.dropped.add('background');
  const clean: DrawingDocument = {
    format: doc.format,
    version: doc.version,
    width: size(doc.width, 1600, 'width'),
    height: size(doc.height, 900, 'height'),
    background,
    fabric: {
      version: typeof doc.fabric?.version === 'string' && /^[\w.-]*$/.test(doc.fabric.version) ? doc.fabric.version : '',
      objects: Array.isArray(doc.fabric?.objects) ? cleanObjects(doc.fabric.objects, ctx) : [],
    },
  };
  if (doc.meta) clean.meta = doc.meta;
  return { doc: clean, dropped: Array.from(ctx.dropped) };
}

/** True for raster `data:image/…;base64` URLs and absolute http(s) URLs on one of `allowedOrigins`. */
export function isAllowedImageUrl(url: string, allowedOrigins: string[]): boolean {
  if (RASTER_DATA_URL.test(url)) return true;
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && allowedOrigins.includes(u.origin);
  } catch {
    return false;
  }
}

function cleanObjects(list: unknown[], ctx: Ctx): unknown[] {
  return list.map((o) => cleanObject(o, ctx)).filter((o): o is Record<string, unknown> => !!o);
}

function cleanObject(raw: unknown, ctx: Ctx): Record<string, unknown> | undefined {
  if (!isRecord(raw) || typeof raw['type'] !== 'string') {
    ctx.dropped.add('type:unknown');
    return undefined;
  }
  const type = raw['type'];
  const extra = hasOwn(TYPES, type.toLowerCase()) ? TYPES[type.toLowerCase()] : undefined;   // not 'constructor' / '__proto__'
  if (!extra || ctx.depth >= MAX_DEPTH) {
    ctx.dropped.add(`type:${/^\w{1,40}$/.test(type) ? type : 'unknown'}`);
    return undefined;
  }
  if (type.toLowerCase() === 'image' && !imageSrc(raw['src'], ctx).ok) {
    ctx.dropped.add('src');
    return undefined;
  }
  ctx.depth++;
  const r = cleanRecord(raw, { ...COMMON, ...extra }, ctx, ['type']);
  ctx.depth--;
  if (!r.ok) return undefined;
  const out = r.value as Record<string, unknown>;
  out['type'] = CANONICAL_TYPE[type.toLowerCase()];
  return out;
}

/** Keeps the keys in `schema` whose value passes; records every other key in `ctx.dropped`. */
function cleanRecord(raw: Record<string, unknown>, schema: Record<string, Check>, ctx?: Ctx, keep: string[] = []) {
  const out: Record<string, unknown> = {};
  for (const k of keep) out[k] = raw[k];
  for (const [key, value] of Object.entries(raw)) {
    if (keep.includes(key) || value === undefined) continue;
    const check = Object.prototype.hasOwnProperty.call(schema, key) ? schema[key] : undefined;
    const result = check ? check(value, ctx ?? { origins: [], dropped: new Set(), depth: 0 }) : fail;
    if (result.ok) out[key] = result.value;
    else ctx?.dropped.add(/^\w{1,40}$/.test(key) ? key : 'unknownProperty');
  }
  return ok(out);
}

/** `Object.hasOwn` (ES2022) — the workspace lib is ES2020. */
function hasOwn(o: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
