import { PresentationEasing, PresentationItem, PresentationModel, PresentationStop } from '@okr/shared-models';

/** A rectangle in unscaled canvas coordinates; (x, y) is the top-left before rotating around the centre. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number; // degrees, clockwise, around the centre
}

/**
 * What the viewport shows: the canvas point (x, y) sits at the viewport centre, scaled by `zoom`,
 * and the canvas is turned by `-rotation` so that a rect rotated by `rotation` appears upright.
 */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
  rotation: number;
}

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

/** Below this |log(zb / za)| a leg counts as "no zoom change" and x/y move by plain easing. */
const ZOOM_EPSILON = 1e-6;

const ZERO_RECT: Rect = { x: 0, y: 0, w: 0, h: 0, rotation: 0 };

/*-------------------------- bounds --------------------------------*/

/** The corners of a rect after rotating it around its centre. */
function rectCorners(r: Rect): { x: number; y: number }[] {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const rad = ((r.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [
    [-r.w / 2, -r.h / 2],
    [r.w / 2, -r.h / 2],
    [r.w / 2, r.h / 2],
    [-r.w / 2, r.h / 2],
  ].map(([dx, dy]) => ({ x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos }));
}

/** The axis-aligned box around all items (rotated corners included); a zero rect for no items. */
export function itemsBounds(items: PresentationItem[]): Rect {
  if (items.length === 0) return { ...ZERO_RECT };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    const corners = item.rotation ? rectCorners(item) : [{ x: item.x, y: item.y }, { x: item.x + item.w, y: item.y + item.h }];
    for (const c of corners) {
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x);
      maxY = Math.max(maxY, c.y);
    }
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, rotation: 0 };
}

/**
 * What a stop frames: an item stop its item, a viewport stop its own rect, an overview stop the
 * whole canvas. An item stop whose item is gone falls back to the overview.
 */
export function stopRect(stop: PresentationStop, p: PresentationModel): Rect {
  const items = p.items ?? [];
  switch (stop.kind) {
    case 'item': {
      const item = items.find(i => i.key === stop.itemKey);
      if (item) return { x: item.x, y: item.y, w: item.w, h: item.h, rotation: item.rotation ?? 0 };
      return itemsBounds(items);
    }
    case 'viewport':
      return { x: stop.x, y: stop.y, w: stop.w, h: stop.h, rotation: stop.rotation ?? 0 };
    default:
      return itemsBounds(items);
  }
}

/*-------------------------- camera --------------------------------*/

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * The camera that shows the rect centred and as large as fits, leaving `padding` (fraction of the
 * viewport) free on each side. A rotated rect turns the camera with it; the fit uses the rect's
 * own w/h, so it appears upright and filling the viewport. Zoom is clamped to MIN_ZOOM…MAX_ZOOM;
 * a zero-size rect gives zoom 1.
 */
export function cameraForRect(rect: Rect, viewportW: number, viewportH: number, padding = 0.05): Camera {
  const free = Math.max(0, 1 - 2 * padding);
  const fits: number[] = [];
  if (rect.w > 0) fits.push((viewportW * free) / rect.w);
  if (rect.h > 0) fits.push((viewportH * free) / rect.h);
  const zoom = fits.length > 0 ? clampZoom(Math.min(...fits)) : 1;
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, zoom, rotation: rect.rotation ?? 0 };
}

function ease(t: number, easing: PresentationEasing): number {
  if (easing !== 'ease-in-out') return t;
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The signed difference b − a in degrees along the shorter arc (−180…180). */
function shortestArc(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

/**
 * The camera at progress t (0…1, clamped) between a and b. x/y/rotation move linearly (rotation
 * along the shorter arc), zoom on a log scale so a fly from far out to close in feels even.
 */
export function interpolateCamera(a: Camera, b: Camera, t: number, easing: PresentationEasing): Camera {
  const e = ease(Math.min(1, Math.max(0, t)), easing);
  const za = Math.max(a.zoom, MIN_ZOOM);
  const zb = Math.max(b.zoom, MIN_ZOOM);
  const zoom = Math.exp(lerp(Math.log(za), Math.log(zb), e));
  // With a zoom change, x/y follow the inverse zoom: the target's screen offset (b − x)·zoom then
  // shrinks steadily instead of swinging off-screen first. Without one, plain eased lerp.
  const w = Math.abs(Math.log(zb / za)) > ZOOM_EPSILON ? (1 / za - 1 / zoom) / (1 / za - 1 / zb) : e;
  return {
    x: lerp(a.x, b.x, w),
    y: lerp(a.y, b.y, w),
    zoom,
    rotation: a.rotation + shortestArc(a.rotation, b.rotation) * e,
  };
}

/**
 * The camera at progress t of a leg from a to b. With an overview camera the leg runs a → overview
 * in its first half and overview → b in its second, each half eased on its own.
 */
export function legCameraAt(a: Camera, b: Camera, overview: Camera | undefined, t: number, easing: PresentationEasing): Camera {
  if (!overview) return interpolateCamera(a, b, t, easing);
  if (t < 0.5) return interpolateCamera(a, overview, t * 2, easing);
  return interpolateCamera(overview, b, (t - 0.5) * 2, easing);
}

/**
 * The CSS transform for the canvas content element (with `transform-origin: 0 0`) that puts the
 * camera point at the viewport centre, turned by −rotation and scaled by zoom.
 */
export function cameraTransform(c: Camera, viewportW: number, viewportH: number): string {
  return `translate(${viewportW / 2}px, ${viewportH / 2}px) rotate(${-c.rotation}deg) scale(${c.zoom}) translate(${-c.x}px, ${-c.y}px)`;
}
