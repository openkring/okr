/** Page orientation of a drawing; it follows from the page size and is never stored on its own. */
export type DrawingOrientation = 'landscape' | 'portrait';

export interface DrawingPageSize { width: number; height: number }
export interface DrawingBounds { left: number; top: number; width: number; height: number }

/** How the content moves to the new page: every object is scaled by `scale` around 0/0, then moved by `dx`/`dy`. */
export interface DrawingContentTransform { scale: number; dx: number; dy: number }

/** Free space kept around content that had to be scaled down (part of the shorter page side). */
const SCALED_MARGIN = 0.02;

/** The orientation of a page; undefined for a square page (turning it changes nothing). */
export function drawingOrientation(size: DrawingPageSize): DrawingOrientation | undefined {
  if (size.width === size.height) return undefined;
  return size.width > size.height ? 'landscape' : 'portrait';
}

/** The page size in the given orientation: the same page, width and height swapped when needed. */
export function orientDrawingPage(size: DrawingPageSize, orientation: DrawingOrientation): DrawingPageSize {
  const long = Math.max(size.width, size.height);
  const short = Math.min(size.width, size.height);
  return orientation === 'landscape' ? { width: long, height: short } : { width: short, height: long };
}

/**
 * Keeps on the new page what was visible on the old one: content that fits is moved no further than needed, content
 * that is too large is scaled down and centred. What already lay outside the old page does not count.
 * @param bounds the box around all objects; undefined for an empty drawing
 */
export function fitContentToPage(bounds: DrawingBounds | undefined, from: DrawingPageSize, to: DrawingPageSize): DrawingContentTransform {
  const unchanged: DrawingContentTransform = { scale: 1, dx: 0, dy: 0 };
  if (!bounds) return unchanged;
  const left = Math.max(0, bounds.left);
  const top = Math.max(0, bounds.top);
  const width = Math.min(from.width, bounds.left + bounds.width) - left;
  const height = Math.min(from.height, bounds.top + bounds.height) - top;
  if (width < 0 || height < 0) return unchanged;   // nothing was on the page

  if (width <= to.width && height <= to.height) {
    return { scale: 1, dx: Math.min(0, to.width - (left + width)), dy: Math.min(0, to.height - (top + height)) };
  }
  const margin = Math.min(to.width, to.height) * SCALED_MARGIN;
  const scale = Math.min((to.width - 2 * margin) / width, (to.height - 2 * margin) / height);
  return {
    scale,
    dx: (to.width - width * scale) / 2 - left * scale,
    dy: (to.height - height * scale) / 2 - top * scale,
  };
}
