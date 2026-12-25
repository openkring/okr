import {
  localGibsSource, localLimaSource, localOsmSources, MapArea, MapLayerKind, sourceFor, SWITZERLAND, swisstopoSource,
} from './journal-map-area.util';
import { GIBS_BLUE_MARBLE, JournalTileSource } from './journal-map.util';
import { Bbox } from './journal-tiles.util';

/**
 * The base layers the journal map offers (spec 1.126 phase 4, design §2 «What is offered»): one at a time, per layer
 * kind and not per area. Google draws alone; an offline option draws every usable area of its kind over the local
 * GIBS world background (OpenStreetMap additionally over the downloaded satellite tiles); «Weltkarte» is always last.
 */
export type BaseLayerKind = 'google' | 'live' | 'offline' | 'background';
/** Every base-layer id; the journal map section's form offers the same list (`JOURNAL_MAP_LAYER_IDS`, cms-section-util). */
export const BASE_LAYER_IDS = [
  'google-roadmap', 'google-satellite', 'swisstopo-live', 'offline-osm', 'offline-satellite', 'offline-swisstopo', 'world',
] as const;
export interface BaseLayerOption {
  id: (typeof BASE_LAYER_IDS)[number];
  kind: BaseLayerKind;
  sources: JournalTileSource[];
  googleType?: 'roadmap' | 'satellite';
  /**
   * Downloaded tiles drawn beneath `sources` (iPad only): where a Google or live tile does not arrive — a zoom on a slow
   * or dropped connection, or beyond the imagery of a place — the map shows these instead of nothing. Absent in the
   * browser and on the offline options, which draw the downloaded tiles themselves.
   */
  underlay?: JournalTileSource[];
}
export interface BaseLayerInput {
  online: boolean;
  /** Tile URL templates, present only when a Map Tiles session exists for that map type. */
  google: { roadmap?: string; satellite?: string };
  areas: MapArea[];
  /** `${areaId}:${kind}` usable on this device (downloaded). */
  usable: Set<string>;
  /** The map's current view; `undefined` (not known yet) restricts nothing. */
  view: Bbox | undefined;
  /** Base URL of the downloaded tiles; empty where nothing can be downloaded (browser). */
  tilesBaseUrl: string;
}

/** Background levels downloaded for the whole world (`journalTilePlan`). */
const BACKGROUND_MAX_ZOOM = 4;
const GIBS_MAX_ZOOM = 8;
/** Google serves 2D tiles up to z22; beyond the imagery of a place Leaflet keeps the last level. */
const GOOGLE_MAX_ZOOM = 22;

const intersects = ([w, s, e, n]: Bbox, view: Bbox | undefined): boolean =>
  view === undefined || (w <= view[2] && e >= view[0] && s <= view[3] && n >= view[1]);

function googleOption(type: 'roadmap' | 'satellite', urlTemplate: string): BaseLayerOption {
  // The attribution (logo + viewport copyright) is drawn by the map while a Google option is selected.
  return { id: type === 'roadmap' ? 'google-roadmap' : 'google-satellite', kind: 'google', googleType: type,
    sources: [{ urlTemplate, maxNativeZoom: GOOGLE_MAX_ZOOM, attribution: '' }] };
}

/** The usable layers of one kind: each area that has it and has it on this device, with its detail level. */
function usableLayers(input: BaseLayerInput, kind: MapLayerKind): { area: MapArea; maxZoom: number }[] {
  return input.areas.flatMap((area) => {
    const layer = area.layers.find((l) => l.kind === kind);
    return layer && input.usable.has(`${area.id}:${kind}`) ? [{ area, maxZoom: layer.maxZoom }] : [];
  });
}

/** Downloaded satellite tiles of an area: GIBS up to z8, LIMA beyond it in Antarctica (the Antarctica preset). */
function satelliteSources(area: MapArea, maxZoom: number, tilesBaseUrl: string): JournalTileSource[] {
  const antarctic = area.preset === 'antarctica-expedition' || (area.preset === undefined && sourceFor(area.bbox) === 'antarctica');
  return [
    localGibsSource(tilesBaseUrl, Math.min(GIBS_MAX_ZOOM, maxZoom), area.bbox),
    ...(antarctic && maxZoom > GIBS_MAX_ZOOM ? [localLimaSource(tilesBaseUrl, maxZoom, area.bbox)] : []),
  ];
}

/**
 * The downloaded tiles every online option draws beneath its own (iPad): the world background (z0–4, part of every
 * download) and the satellite tiles of the usable areas. Local files only — a live underlay would load every tile twice
 * over the ship's connection. A file that is not on the iPad draws nothing.
 */
function localUnderlay(input: BaseLayerInput): JournalTileSource[] {
  const { tilesBaseUrl } = input;
  if (tilesBaseUrl === '') return [];
  return [
    localGibsSource(tilesBaseUrl, BACKGROUND_MAX_ZOOM),
    ...usableLayers(input, 'satellite').flatMap(({ area, maxZoom }) => satelliteSources(area, maxZoom, tilesBaseUrl)),
  ];
}

export function baseLayerOptions(input: BaseLayerInput): BaseLayerOption[] {
  const { online, google, view, tilesBaseUrl } = input;
  const underlay = localUnderlay(input);
  const withUnderlay = (option: BaseLayerOption): BaseLayerOption => (underlay.length > 0 ? { ...option, underlay } : option);
  const options: BaseLayerOption[] = [];
  if (online && google.roadmap) options.push(withUnderlay(googleOption('roadmap', google.roadmap)));
  if (online && google.satellite) options.push(withUnderlay(googleOption('satellite', google.satellite)));
  if (online && intersects(SWITZERLAND, view)) {
    options.push(withUnderlay({ id: 'swisstopo-live', kind: 'live', sources: [GIBS_BLUE_MARBLE, swisstopoSource(undefined, 18, SWITZERLAND)] }));
  }

  if (tilesBaseUrl !== '') {
    const background = localGibsSource(tilesBaseUrl, BACKGROUND_MAX_ZOOM);
    const satellite = usableLayers(input, 'satellite');
    const satelliteTiles = satellite.flatMap(({ area, maxZoom }) => satelliteSources(area, maxZoom, tilesBaseUrl));
    const inView = (layers: { area: MapArea }[]): boolean => layers.some(({ area }) => intersects(area.bbox, view));

    const osm = usableLayers(input, 'osm');
    if (inView(osm)) {
      options.push({ id: 'offline-osm', kind: 'offline',
        sources: [background, ...satelliteTiles, ...osm.flatMap(({ area, maxZoom }) => localOsmSources(area, maxZoom, tilesBaseUrl))] });
    }
    if (inView(satellite)) options.push({ id: 'offline-satellite', kind: 'offline', sources: [background, ...satelliteTiles] });
    const swisstopo = usableLayers(input, 'swisstopo');
    if (inView(swisstopo)) {
      options.push({ id: 'offline-swisstopo', kind: 'offline',
        sources: [background, ...swisstopo.map(({ area, maxZoom }) => swisstopoSource(tilesBaseUrl, maxZoom, area.bbox))] });
    }
  }

  const localWorld = !online && tilesBaseUrl !== '';
  options.push(localWorld
    ? { id: 'world', kind: 'background', sources: [localGibsSource(tilesBaseUrl, BACKGROUND_MAX_ZOOM)] }
    : withUnderlay({ id: 'world', kind: 'background', sources: [GIBS_BLUE_MARBLE] }));
  return options;
}

/** The stored id when offered, else first google, else first offline, else 'world'. */
export function pickBaseLayer(options: BaseLayerOption[], stored: string | undefined): BaseLayerOption['id'] {
  const offered = options.find((o) => o.id === stored);
  if (offered) return offered.id;
  return (options.find((o) => o.kind === 'google') ?? options.find((o) => o.kind === 'offline'))?.id ?? 'world';
}

/** One downloaded layer of an area on this device. */
export interface DownloadedLayer { area: MapArea; kind: MapLayerKind; maxZoom: number }

/**
 * Everything downloaded on this device as one stack, for maps outside the journal (the tracker, the map section): the
 * world background, then satellite, OpenStreetMap and swisstopo of every downloaded area. Two journals with the same
 * area give its sources once. Empty when nothing is downloaded.
 */
export function downloadedTileSources(downloads: DownloadedLayer[], tilesBaseUrl: string): JournalTileSource[] {
  if (downloads.length === 0 || tilesBaseUrl === '') return [];
  const of = (kind: MapLayerKind): DownloadedLayer[] => downloads.filter((d) => d.kind === kind);
  const all = [
    localGibsSource(tilesBaseUrl, BACKGROUND_MAX_ZOOM),
    ...of('satellite').flatMap(({ area, maxZoom }) => satelliteSources(area, maxZoom, tilesBaseUrl)),
    ...of('osm').flatMap(({ area, maxZoom }) => localOsmSources(area, maxZoom, tilesBaseUrl)),
    ...of('swisstopo').map(({ area, maxZoom }) => swisstopoSource(tilesBaseUrl, maxZoom, area.bbox)),
  ];
  return [...new Map(all.map((t) => [JSON.stringify(t), t])).values()];
}
