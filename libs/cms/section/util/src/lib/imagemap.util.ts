import {
  ButtonAction, ButtonActionConfig, IMAGEMAP_CONFIG_SHAPE, ImageMapArea, ImageMapConfig, ImageMapLayout, ImageMapPanel, ImageMapShape,
} from '@okr/shared-models';

/** Spec 1.205: the image map section. Pure helpers for the reading view and the editor. */

/** Firestore reads return raw documents — older sections lack the newer fields. */
export function withImageMapDefaults(config: Partial<ImageMapConfig> | undefined): ImageMapConfig {
  const c = config ?? {};
  const d = IMAGEMAP_CONFIG_SHAPE;
  return {
    image: c.image ?? { ...d.image },
    areas: (c.areas ?? []).map(normalizeArea),
    panel: c.panel ?? d.panel,
    layout: c.layout ?? d.layout,
    imageWidth: c.imageWidth ?? d.imageWidth,
    rowClick: c.rowClick ?? d.rowClick,
    initial: c.initial ?? d.initial,
    ...(c.initialImage ? { initialImage: c.initialImage } : {}),
    hint: c.hint ?? d.hint,
    columns: c.columns ?? [],
    areaVisibility: c.areaVisibility ?? d.areaVisibility,
    markerIcon: c.markerIcon ?? d.markerIcon,
    markerSize: c.markerSize ?? d.markerSize,
    markerColor: c.markerColor ?? d.markerColor,
    showLabels: c.showLabels ?? d.showLabels,
    highlightColor: c.highlightColor ?? d.highlightColor,
    highlightOpacity: c.highlightOpacity ?? d.highlightOpacity,
  };
}

/** Coalesces the optional fields of an area so the template never sees `undefined`. */
export function normalizeArea(area: Partial<ImageMapArea>): ImageMapArea {
  return {
    id: area.id ?? newAreaId(),
    label: area.label ?? '',
    shape: area.shape ?? 'point',
    coords: Array.isArray(area.coords) ? area.coords.map(Number) : [],
    icon: area.icon ?? '',
    action: area.action ?? noAction(),
    ...(area.image ? { image: area.image } : {}),
    caption: area.caption ?? '',
    values: area.values ?? {},
  };
}

export function noAction(): ButtonActionConfig {
  return { type: ButtonAction.None, url: '', altText: '' };
}

/** A short random id, unique within one section. */
export function newAreaId(): string {
  return 'a' + Math.random().toString(36).slice(2, 10);
}

/** Clamps to 0..100 and rounds to two decimals (spec §6.2). */
export function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)) * 100) / 100;
}

/** Number of coordinates a shape needs at least. */
export function minCoords(shape: ImageMapShape): number {
  switch (shape) {
    case 'point': return 2;
    case 'rect': return 4;
    case 'circle': return 3;
    case 'polygon': return 6;
  }
}

/** True when the coordinates fit the shape: count, even pairs for polygons, all within 0..100, extents > 0. */
export function hasValidCoords(area: Pick<ImageMapArea, 'shape' | 'coords'>): boolean {
  const c = area.coords ?? [];
  if (c.length < minCoords(area.shape)) return false;
  if (!c.every((v) => Number.isFinite(v) && v >= 0 && v <= 100)) return false;
  switch (area.shape) {
    case 'point': return c.length === 2;
    case 'rect': return c.length === 4 && c[2] > 0 && c[3] > 0 && c[0] + c[2] <= 100.001 && c[1] + c[3] <= 100.001;
    case 'circle': return c.length === 3 && c[2] > 0;
    case 'polygon': return c.length % 2 === 0;
  }
}

/** `points` attribute of an SVG polygon in the 0..100 viewBox. */
export function polygonPoints(coords: number[]): string {
  const pairs: string[] = [];
  for (let i = 0; i + 1 < coords.length; i += 2) pairs.push(`${coords[i]},${coords[i + 1]}`);
  return pairs.join(' ');
}

/** The point a marker or label of an area is anchored at, in percent. */
export function areaCenter(area: Pick<ImageMapArea, 'shape' | 'coords'>): { x: number; y: number } {
  const c = area.coords ?? [];
  switch (area.shape) {
    case 'point':
    case 'circle':
      return { x: c[0] ?? 0, y: c[1] ?? 0 };
    case 'rect':
      return { x: (c[0] ?? 0) + (c[2] ?? 0) / 2, y: (c[1] ?? 0) + (c[3] ?? 0) / 2 };
    case 'polygon': {
      let x = 0, y = 0, n = 0;
      for (let i = 0; i + 1 < c.length; i += 2) { x += c[i]; y += c[i + 1]; n++; }
      return n ? { x: x / n, y: y / n } : { x: 0, y: 0 };
    }
  }
}

/** Moves an area by (dx, dy) percent, keeping it inside the image. */
export function moveArea(area: ImageMapArea, dx: number, dy: number): ImageMapArea {
  const c = [...area.coords];
  switch (area.shape) {
    case 'point':
    case 'circle': {
      c[0] = clampPct(c[0] + dx);
      c[1] = clampPct(c[1] + dy);
      break;
    }
    case 'rect': {
      c[0] = clampPct(Math.min(100 - c[2], Math.max(0, c[0] + dx)));
      c[1] = clampPct(Math.min(100 - c[3], Math.max(0, c[1] + dy)));
      break;
    }
    case 'polygon': {
      const xs = c.filter((_, i) => i % 2 === 0), ys = c.filter((_, i) => i % 2 === 1);
      const ddx = Math.min(100 - Math.max(...xs), Math.max(-Math.min(...xs), dx));
      const ddy = Math.min(100 - Math.max(...ys), Math.max(-Math.min(...ys), dy));
      for (let i = 0; i < c.length; i++) c[i] = clampPct(c[i] + (i % 2 === 0 ? ddx : ddy));
      break;
    }
  }
  return { ...area, coords: c };
}

/** A rectangle from two drag corners, normalised to [x, y, w, h]. */
export function rectFromDrag(x1: number, y1: number, x2: number, y2: number): number[] {
  const x = clampPct(Math.min(x1, x2)), y = clampPct(Math.min(y1, y2));
  return [x, y, clampPct(Math.abs(clampPct(x2) - clampPct(x1))), clampPct(Math.abs(clampPct(y2) - clampPct(y1)))];
}

/** A circle from its centre and a drag point; the radius is in percent of the WIDTH, so `aspect` = width / height. */
export function circleFromDrag(cx: number, cy: number, x: number, y: number, aspect = 1): number[] {
  const dx = x - cx, dy = (y - cy) / aspect;
  return [clampPct(cx), clampPct(cy), clampPct(Math.sqrt(dx * dx + dy * dy))];
}

/** A label that is not yet used by another area: «Bereich 3», «Bereich 4» … */
export function nextAreaLabel(areas: ImageMapArea[], base: string): string {
  const used = new Set(areas.map((a) => a.label));
  for (let n = areas.length + 1; ; n++) {
    const label = `${base} ${n}`;
    if (!used.has(label)) return label;
  }
}

/** Where the panel effectively sits: phones stack `side` (table → below, image/detail → replace), spec §5.4. */
export function effectiveLayout(panel: ImageMapPanel, layout: ImageMapLayout, narrow: boolean): ImageMapLayout {
  if (!narrow || layout !== 'side') return layout;
  return panel === 'table' ? 'below' : 'replace';
}

/** True for an internal route (`/…`, `@TID@` allowed). */
export function isImageMapNavigateUrl(url: string | undefined): boolean {
  return /^\/\S*$/.test((url ?? '').trim());
}

/** True for an external web address. */
export function isImageMapBrowseUrl(url: string | undefined): boolean {
  return /^https?:\/\/\S+$/i.test((url ?? '').trim());
}

/** True when an action needs a url (Navigate, Browse, Download). */
export function imageMapActionNeedsUrl(type: ButtonAction | undefined): boolean {
  return type === ButtonAction.Navigate || type === ButtonAction.Browse || type === ButtonAction.Download;
}

/** The actions offered for an area (spec §4.3). */
export const IMAGEMAP_ACTIONS: readonly ButtonAction[] = [
  ButtonAction.None, ButtonAction.Navigate, ButtonAction.Browse, ButtonAction.Download, ButtonAction.Zoom,
];

const COLOR_NAMES = ['primary', 'secondary', 'tertiary', 'success', 'warning', 'danger', 'light', 'medium', 'dark', 'white'];

/** The CSS colour of a stored `ColorIonic` (a number). */
export function imageMapColorVar(color: number | undefined): string {
  return `var(--ion-color-${COLOR_NAMES[color ?? 0] ?? 'primary'})`;
}

/** Marker size in px. */
export function imageMapMarkerPx(size: string | undefined): number {
  return size === 'S' ? 20 : size === 'L' ? 40 : 28;
}

/** Replaces the tenant token of an internal route. */
export function imageMapRoute(url: string, tenantId: string): string {
  return url.replace(/@TID@/g, tenantId);
}
