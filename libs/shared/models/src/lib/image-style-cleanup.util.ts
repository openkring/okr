import { REMOVED_IMAGE_STYLE_FIELDS } from './image.model';

export interface ImageStyleCleanupOptions {
  /** keep every fixed height (the hero, whose logo is letterboxed by code) */
  keepHeight?: boolean;
  /**
   * leave `properties.imageStyle` of a document that has `properties.blocks` as it is: the classic fields of an article
   * with blocks stay byte-identical until their own clean-up (1.173 §11, not before 2026-12-22)
   */
  keepClassicStyle?: boolean;
}

/** What cleaning one stored document did; counts only, never values. */
export interface ImageStyleCleanup {
  /** the document with every `imageStyle` cleaned; the input is not changed */
  value: unknown;
  /** number of image styles that changed */
  styles: number;
  /** per removed field: how many styles held it */
  removed: Record<string, number>;
  /** styles whose fixed height (without a crop) became the whole image */
  heightReset: number;
}

/** fields every full style has had since the start; a partial style (an article's) leaves defaults out */
const FULL_STYLE_KEYS = ['imgIxParams', 'width', 'border', 'borderRadius', 'isThumbnail', 'slot'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** a height that is a real size, not 'auto' or nothing */
export function isFixedHeight(height: unknown): boolean {
  return typeof height === 'string' && height.trim() !== '' && height.trim() !== 'auto';
}

/**
 * Removes the image-style fields of 2026-11-27 (REMOVED_IMAGE_STYLE_FIELDS) from every object stored under a key
 * `imageStyle`, at any depth (section properties, article and mail blocks, columns).
 *
 * `fill` is merged into `height`: a fixed height now always means a cropped box. A style that had a fixed height
 * WITHOUT `fill: true` showed the whole image, letterboxed; it keeps showing the whole image by losing the height
 * (deleted in a partial style such as an article's, set to 'auto' in a full one). This applies only to a style that still
 * holds a retired field: a cleaned one (or one the new app stored) means a crop by its fixed height. Thumbnails keep their height (it
 * sizes the thumbnail), and so does every style when `keepHeight` is set (the hero, whose logo is letterboxed by code).
 */
export function cleanStoredImageStyles(doc: unknown, options: ImageStyleCleanupOptions = {}): ImageStyleCleanup {
  const keepHeight = options.keepHeight ?? false;
  const result: ImageStyleCleanup = { value: doc, styles: 0, removed: {}, heightReset: 0 };
  const props = isObject(doc) ? doc['properties'] : undefined;
  if (options.keepClassicStyle && isObject(doc) && isObject(props) && Array.isArray(props['blocks']) && 'imageStyle' in props) {
    const { imageStyle, ...rest } = props;
    const cleaned = walk({ ...doc, properties: rest }, false, keepHeight, result) as Record<string, unknown>;
    if (result.styles === 0) return result;
    result.value = { ...cleaned, properties: { ...(cleaned['properties'] as Record<string, unknown>), imageStyle } };
    return result;
  }
  result.value = walk(doc, false, keepHeight, result);
  return result;
}

/** an article whose content is blocks (1.173): its classic fields wait for their own clean-up */
export function hasArticleBlocks(doc: unknown): boolean {
  const props = isObject(doc) ? doc['properties'] : undefined;
  return isObject(props) && Array.isArray(props['blocks']);
}

function walk(value: unknown, isStyle: boolean, keepHeight: boolean, result: ImageStyleCleanup): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => walk(item, false, keepHeight, result));
    return items.some((item, i) => item !== value[i]) ? items : value;
  }
  if (!isObject(value)) return value;
  if (isStyle) return cleanStyle(value, keepHeight, result);
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = walk(v, key === 'imageStyle', keepHeight, result);
    if (out[key] !== v) changed = true;
  }
  return changed ? out : value;
}

function cleanStyle(style: Record<string, unknown>, keepHeight: boolean, result: ImageStyleCleanup): Record<string, unknown> {
  const out: Record<string, unknown> = { ...style };
  let changed = false;
  // only a style still in the old format (it holds a retired field) can mean «whole image» with a fixed height; once cleaned,
  // a fixed height is the crop, so a second run must leave it (a style stored by the new app holds none of these fields)
  const isOldFormat = REMOVED_IMAGE_STYLE_FIELDS.some((field) => field in style);
  if (!keepHeight && isOldFormat && style['fill'] !== true && style['isThumbnail'] !== true && isFixedHeight(style['height'])) {
    // a full style keeps every field; a partial one (an article's) stores only what differs from the defaults
    if (FULL_STYLE_KEYS.every((key) => key in style)) out['height'] = 'auto';
    else delete out['height'];
    result.heightReset++;
    changed = true;
  }
  for (const field of REMOVED_IMAGE_STYLE_FIELDS) {
    if (field in out) {
      delete out[field];
      result.removed[field] = (result.removed[field] ?? 0) + 1;
      changed = true;
    }
  }
  if (!changed) return style;
  result.styles++;
  return out;
}
