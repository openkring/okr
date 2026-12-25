import type * as L from 'leaflet';
import type * as ProtomapsLeaflet from 'protomaps-leaflet';

import type { TileSource } from './route-map';

/** A missing or zero-byte raster tile (empty-tile marker) draws nothing instead of a broken image. */
export const TRANSPARENT_TILE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

/** protomaps-leaflet, loaded only when a map shows a vector layer; it extends the global `L.GridLayer`. */
export async function loadVectorTiles(leaflet: typeof L): Promise<typeof ProtomapsLeaflet> {
  (globalThis as { L?: unknown }).L ??= leaflet;
  return import('protomaps-leaflet');
}

/**
 * An OpenStreetMap vector layer with a transparent sea (design §6): the light flavour without its water polygons
 * and without a background fill, so the satellite or background tiles below show through. The rules are filtered on
 * the built layer because `paintRules(flavor)` needs the flavour object of `@protomaps/basemaps`, which is not a
 * dependency of ours. A zero-byte `.mvt` (empty-tile marker, design §5) decodes as a tile without layers: it draws
 * nothing, like an ocean tile.
 */
export function vectorTileLayer(lib: typeof ProtomapsLeaflet, t: TileSource, bounds: L.LatLngBounds | undefined): L.TileLayer {
  const layer = lib.leafletLayer({
    url: t.urlTemplate, flavor: 'light', lang: 'de', maxDataZoom: t.maxNativeZoom, attribution: t.attribution,
    ...(bounds ? { bounds } : {}),
  }) as unknown as L.TileLayer & { paintRules: ProtomapsLeaflet.PaintRule[]; backgroundColor?: string };
  layer.paintRules = layer.paintRules.filter((r) => !(r.dataLayer === 'water' && r.symbolizer instanceof lib.PolygonSymbolizer));
  layer.backgroundColor = undefined;
  return layer;
}
