import type * as MapLibre from 'maplibre-gl';

import type { JournalTileSource } from '@okr/travel-journal-util';

/**
 * Shared MapLibre plumbing of the flyover and the book maps: the lazy import (so no start bundle carries
 * MapLibre), its worker and stylesheet as app assets under `assets/maplibre/` (also offline on the iPad) and
 * the style made of the journal's raster layers. Vector layers (OpenStreetMap) are ignored.
 */
const ASSET_BASE = 'assets/maplibre/';
let stylesheetAdded = false;
let workerSet = false;

export function addMapLibreStylesheet(): void {
  if (stylesheetAdded || typeof document === 'undefined') return;
  stylesheetAdded = true;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `${ASSET_BASE}maplibre-gl.css`;
  document.head.appendChild(link);
}

/** Loads MapLibre and points it at the worker asset. */
export async function loadMapLibre(): Promise<typeof MapLibre> {
  const lib = await import('maplibre-gl');
  if (!workerSet) {
    workerSet = true;
    lib.setWorkerUrl(new URL(`${ASSET_BASE}maplibre-gl-worker.mjs`, document.baseURI).href);
  }
  return lib;
}

interface RasterPart { id: string; source: MapLibre.RasterSourceSpecification; layer: MapLibre.RasterLayerSpecification }

/** One raster source and layer per tile source, lowest first; vector sources (OpenStreetMap) are left out. */
function rasterParts(tiles: JournalTileSource[]): RasterPart[] {
  return tiles.filter((t) => t.kind !== 'vector').map((t, i) => ({
    id: `t${i}`,
    source: {
      type: 'raster', tiles: [t.urlTemplate], tileSize: 256, maxzoom: t.maxNativeZoom, minzoom: t.minNativeZoom ?? 0,
      attribution: t.attribution, ...(t.bounds ? { bounds: t.bounds } : {}),
    },
    layer: { id: `t${i}`, type: 'raster', source: `t${i}`, ...(t.minZoom !== undefined ? { minzoom: t.minZoom } : {}) },
  }));
}

/** Replaces the raster layers of a running map (its style is loaded) by `tiles`, below the layer `beforeId`. */
export function replaceRasterLayers(map: MapLibre.Map, tiles: JournalTileSource[], beforeId: string): void {
  for (let i = 0; map.getSource(`t${i}`); i++) {
    if (map.getLayer(`t${i}`)) map.removeLayer(`t${i}`);
    map.removeSource(`t${i}`);
  }
  for (const part of rasterParts(tiles)) {
    map.addSource(part.id, part.source);
    map.addLayer(part.layer, map.getLayer(beforeId) ? beforeId : undefined);
  }
}

/** A background and one raster layer per tile source (the first listed is drawn lowest). */
export function rasterStyle(tiles: JournalTileSource[], background: string, projection?: 'globe'): MapLibre.StyleSpecification {
  const sources: Record<string, MapLibre.RasterSourceSpecification> = {};
  const layers: MapLibre.LayerSpecification[] = [{ id: 'bg', type: 'background', paint: { 'background-color': background } }];
  for (const part of rasterParts(tiles)) {
    sources[part.id] = part.source;
    layers.push(part.layer);
  }
  return { version: 8, ...(projection ? { projection: { type: projection } } : {}), sources, layers };
}
