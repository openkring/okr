import type * as MapLibre from 'maplibre-gl';

import { getSvgIconUrl } from '@okr/shared-util-core';
import { Box, bookMapBounds, bookMapMaxZoom, bookMapPixels, iconImageSrc, JournalTileSource, LegIcon, LngLat, mmToPx } from '@okr/travel-journal-util';

import { loadMapLibre, rasterStyle } from './journal-maplibre';

/**
 * The maps of the printed book (design 2026-10-24 §8): the overview, one map per stretch, map and track sections and the cover back,
 * drawn with MapLibre into an off-screen canvas of the frame size at print resolution and returned as a JPEG.
 *
 * The map runs at pixel ratio 1 with a container of the final pixel size, so one screen pixel is one print pixel
 * and the tiles are fetched at the zoom the frame needs (not blown up from a coarser one). The stop dots, their
 * numbers and the credit line are painted on top in 2D with the same px/mm scale, which keeps them sharp and
 * independent of any glyph server. CORS: MapLibre fetches raster tiles with CORS requests, so a source without
 * `Access-Control-Allow-Origin` shows up as missing tiles (black), never as a tainted canvas; GIBS and
 * swisstopo send `*`; local tiles are served from the app's own origin.
 */
export interface BookMapSpec {
  box: Box;
  dpi: number;
  layers: JournalTileSource[];
  /** The route to fit (overview: all stops; stretch: previous and this footprint). */
  route: [number, number][];
  stops: { lng: number; lat: number; n: number }[];
  /** A great-circle arc ([lng, lat]); drawn instead of the straight `route` line, and part of the fitted area. */
  legPath?: [number, number][];
  /** Section maps: the lines to draw in place of `route` / `legPath`, not joined to each other (may be empty). */
  lines?: [number, number][][];
  /** The positions the map must show, in place of everything drawn. */
  fit?: [number, number][];
  /** A close-up: zooms in beyond the imagery when the fitted area is small. */
  detail?: boolean;
  /** Imagery credit, printed small in the lower left corner; omit it for maps that carry none. */
  credit?: string;
  /** The trip plan ([lng, lat], 1.234): a faint dashed line under the route, part of the fitted area. */
  plan?: [number, number][];
  /** «Unterwegs mit»: a transport icon in a white disc halfway along each leg, under the stop dots. */
  legIcons?: LegIcon[];
}

/** Total time for the map to load and its tiles to arrive. */
const WAIT_BUDGET_MS = 20_000;
const JPEG_QUALITY = 0.95;
const PAD_RATIO = 0.12;
const DOT_DIAMETER_MM = 3.8;
const LINE_MM = 0.7;
const CREDIT_MM = 1.9;
const LEG_ICON_MM = 5.2;
/** How far a close-up zooms in, whatever the imagery. */
const DETAIL_MAX_ZOOM = 17;

/** Resolves true when `event` fired, false when the shared deadline ran out first. The listener is gone either way. */
function waitFor(map: MapLibre.Map, event: 'load' | 'idle', deadline: number, before?: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (fired: boolean) => {
      clearTimeout(timer);
      map.off(event, onEvent);
      resolve(fired);
    };
    const onEvent = () => done(true);
    const timer = setTimeout(() => done(false), Math.max(0, deadline - Date.now()));
    map.on(event, onEvent);
    before?.(); // after the listener exists: idle may fire in the very next frame
  });
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('book map: JPEG export failed'))), 'image/jpeg', JPEG_QUALITY);
  });
}

/** The transport icons as images, by name; an icon that does not load is left out (the map is drawn without it). */
async function loadIcons(icons: LegIcon[]): Promise<Map<string, HTMLImageElement>> {
  const names = [...new Set(icons.map((i) => i.icon))];
  const loaded = await Promise.all(names.map((name) => new Promise<[string, HTMLImageElement] | undefined>((resolve) => {
    const img = new Image();
    img.onload = () => resolve([name, img]);
    img.onerror = () => resolve(undefined);
    // the journal pages bundle these icons (JOURNAL_ICONS): a data URL, so the canvas is never tainted
    img.src = iconImageSrc(getSvgIconUrl('', name));
  })));
  return new Map(loaded.filter((e): e is [string, HTMLImageElement] => e !== undefined));
}

function paintLegIcons(ctx: CanvasRenderingContext2D, map: MapLibre.Map, spec: BookMapSpec, images: Map<string, HTMLImageElement>): void {
  const radius = mmToPx(LEG_ICON_MM, spec.dpi) / 2;
  for (const leg of spec.legIcons ?? []) {
    const img = images.get(leg.icon);
    if (!img) continue;
    const p = map.project([leg.lng, leg.lat]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = Math.max(2, radius * 0.14);
    ctx.strokeStyle = '#ff7a3d';
    ctx.stroke();
    const size = radius * 1.2;
    ctx.drawImage(img, p.x - size / 2, p.y - size / 2, size, size);
  }
}

function paintOverlay(ctx: CanvasRenderingContext2D, map: MapLibre.Map, spec: BookMapSpec, height: number, icons: Map<string, HTMLImageElement>): void {
  paintLegIcons(ctx, map, spec, icons);
  const radius = mmToPx(DOT_DIAMETER_MM, spec.dpi) / 2;
  for (const stop of spec.stops) {
    const p = map.project([stop.lng, stop.lat]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = Math.max(2, radius * 0.18);
    ctx.strokeStyle = '#10253d';
    ctx.stroke();
    ctx.fillStyle = '#10253d';
    ctx.font = `700 ${Math.round(radius * 1.1)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(stop.n), p.x, p.y + radius * 0.05);
  }
  if (spec.credit) {
    const size = mmToPx(CREDIT_MM, spec.dpi);
    const margin = mmToPx(2.5, spec.dpi);
    ctx.font = `${Math.round(size)}px sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#d4d4d4';
    ctx.fillText(spec.credit, margin, height - margin);
  }
}

export interface BookMapResult {
  blob: Blob;
  /** The wait ran out before all tiles were in: the JPEG shows what was drawn, with gaps. The caller should warn. */
  incomplete: boolean;
  /** Tile or source requests that failed (also normal outside a layer's coverage). */
  tileErrors: number;
}

/**
 * Renders one book map; the map and its container are gone again when the promise settles. A timeout does not
 * reject (ruling R8): the result is flagged `incomplete`. It rejects only when nothing can be drawn at all
 * (no positions, style or 2D canvas unavailable).
 */
export async function renderBookMap(spec: BookMapSpec): Promise<BookMapResult> {
  const { width, height } = bookMapPixels(spec.box, spec.dpi);
  const lib = await loadMapLibre();
  const container = document.createElement('div');
  container.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:${height}px;pointer-events:none;`;
  document.body.appendChild(container);
  let map: MapLibre.Map | undefined;
  try {
    const lines = (spec.lines ?? [spec.legPath && spec.legPath.length > 1 ? spec.legPath : spec.route]).filter((l) => l.length > 1);
    const plan = spec.plan && spec.plan.length > 1 ? spec.plan : [];
    const fitted: LngLat[] = spec.fit ?? [...spec.route, ...(spec.legPath ?? []), ...spec.stops.map((s): LngLat => [s.lng, s.lat]), ...plan];
    const bounds = bookMapBounds(fitted, PAD_RATIO);
    if (!bounds) throw new Error('book map: no positions to show');
    const dotPx = mmToPx(DOT_DIAMETER_MM, spec.dpi);
    const raster = spec.layers.filter((l) => l.kind !== 'vector');
    map = new lib.Map({
      container,
      style: rasterStyle(raster, '#000000'),
      bounds,
      fitBoundsOptions: { padding: Math.round(dotPx), maxZoom: spec.detail ? DETAIL_MAX_ZOOM : bookMapMaxZoom(raster.map((l) => l.maxNativeZoom)) },
      pixelRatio: 1,
      maxCanvasSize: [8192, 8192],
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });
    const m = map;
    let tileErrors = 0;
    m.on('error', () => {
      // tile errors are normal outside a layer's coverage; they are counted, not fatal
      tileErrors++;
    });
    const deadline = Date.now() + WAIT_BUDGET_MS;
    let incomplete = false;
    if (!(await waitFor(m, 'load', deadline))) incomplete = true;
    if (!m.isStyleLoaded()) throw new Error('book map: style did not load');
    if (plan.length > 1) {
      // under the route: the plan as it was, faint and dashed (1.234)
      m.addSource('plan', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: plan } } });
      m.addLayer({ id: 'plan', type: 'line', source: 'plan', layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: { 'line-color': '#555555', 'line-width': mmToPx(LINE_MM, spec.dpi), 'line-opacity': 0.35, 'line-dasharray': [2, 2] } });
    }
    if (lines.length > 0) {
      m.addSource('line', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } } });
      const w = mmToPx(LINE_MM, spec.dpi);
      m.addLayer({ id: 'line-casing', type: 'line', source: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#10253d', 'line-width': w * 1.8 } });
      m.addLayer({ id: 'line', type: 'line', source: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ff7a3d', 'line-width': w } });
    }
    if (!(await waitFor(m, 'idle', deadline, () => m.triggerRepaint()))) incomplete = true;

    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('book map: no 2D canvas');
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    const gl = m.getCanvas();
    ctx.drawImage(gl, 0, 0, width, height);
    paintOverlay(ctx, m, spec, height, await loadIcons(spec.legIcons ?? []));
    const blob = await toBlob(out);
    out.width = 0;
    out.height = 0;
    return { blob, incomplete, tileErrors };
  } finally {
    map?.remove();
    container.remove();
  }
}
