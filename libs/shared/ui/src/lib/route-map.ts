import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, input, model, output, untracked, ViewEncapsulation } from '@angular/core';
import { ActionSheetController, IonIcon } from '@ionic/angular';
import type * as L from 'leaflet';
import { loadLeaflet } from './leaflet-loader';
import { circleDrawOrder, circleFitKey } from './route-map-circles.util';
import type * as ProtomapsLeaflet from 'protomaps-leaflet';

import { ENV, googleMapsHeaders, googleTileImage, usesIosMapsKey } from '@okr/shared-config';
import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';

import { googleMapsLogoUrl } from './google-maps-logo';
import { loadVectorTiles, TRANSPARENT_TILE, vectorTileLayer } from './vector-tile-layer';
import { landRings, loadWorldOutline } from './world-outline-loader';

/**
 * A map with a dashed route line and round photo pins (travel journal overview, spec 1.113 §9.1).
 * Leaflet is loaded lazily on first render; its stylesheet is global in the apps that use it. Without a
 * tile source (offline, or tiles not yet downloaded) route and pins still show on a plain background.
 * Layers can be raster tiles or OpenStreetMap vector tiles (`kind: 'vector'`, drawn by protomaps-leaflet,
 * which is loaded only when such a layer is on the map); `bounds` limits a layer to its area.
 * `places` are named points (e.g. landing sites): small dots, labelled from PLACE_LABEL_ZOOM on, never refitted to.
 * A place with a `key` can be tapped, on the dot or its label (`placeClicked`); without one it is only drawn.
 *
 * Base layers (spec 1.126 phase 4, design §2): with `baseLayers`, the map draws only the selected option's sources
 * and offers a round layer button that opens an ActionSheet. While a Google option is selected it shows the official
 * Google Maps logo (bottom left) and `googleAttribution` as the attribution prefix. Without `baseLayers`, `tiles` is
 * drawn as before. The OpenStreetMap sea is transparent (design §6), so satellite or background tiles show through.
 *
 * `center` (with `zoom`, default 13) pins the view to one spot instead of fitting to route and pins (the journal's
 * footprint map); route and pins still draw. The view is set again when `center` or `zoom` change and when the container
 * is resized, not when the route or pins change, so the user's own pan survives data updates.
 *
 * Overlays (spec 2.122, e.g. «Eisberge»): switchable marker layers on top of the base layer, offered as toggles in the
 * same ActionSheet. The map only reports a toggle (`overlayToggled`); the caller owns the `on` state and the markers.
 * Overlay markers never refit the map and carry their source's attribution while shown.
 *
 * Circles (`circles`): points sized by their `radius`, each with a popup. The map fits to them (up to CIRCLE_FIT_MAX_ZOOM)
 * only when it has neither route, pins, `planBehind` nor `center`, and again only when their places change.
 *
 * `keepCenter` (with `center`, spec 1.233 §9.3: the journal's map editor) holds the map at `center`: the end of a drag or
 * zoom sets it back there at the current zoom, and `zoomedByUser` reports a zoom the user made, never one of the map's own
 * (see `holdCenter`). It is read when the map is created. Off by default: then no listener is added and nothing is emitted.
 */
export interface RoutePin { key: string; lat: number; lng: number; thumbnailUrl?: string; label: string }
/** A planned stop of a trip (1.234): a hollow dot with a popup; `skipped` (passed by, not visited) is drawn faint. */
export interface RoutePlanStop { key: string; lat: number; lng: number; label: string; detail: string; skipped: boolean }
export interface RoutePlace { name: string; lat: number; lng: number; key?: string }
/** A transport icon halfway along a leg (journal 1.234): `iconUrl` is the icon's image, `planned` draws it faded. */
export interface RouteLegIcon { lat: number; lng: number; iconUrl: string; label: string; planned?: boolean }
export interface TileSource {
  urlTemplate: string;
  maxNativeZoom: number;
  attribution: string;
  minZoom?: number;
  minNativeZoom?: number;
  kind?: 'raster' | 'vector';
  bounds?: [west: number, south: number, east: number, north: number];
}
/** The visible map: bounds as [west, south, east, north] and the zoom. */
export interface MapView { bounds: [number, number, number, number]; zoom: number }
/** One selectable base layer: the shared-ui mirror of the journal's `BaseLayerOption`, plus its label. */
/**
 * `underlay`: tiles drawn beneath `sources` as plain images (never Google), e.g. downloaded tiles under a live layer, so a
 * tile of `sources` that does not arrive (a zoom on a dropped connection) shows them instead of nothing.
 */
export interface RouteBaseLayer { id: string; label: string; sources: TileSource[]; googleType?: 'roadmap' | 'satellite'; underlay?: TileSource[] }
/** A point sized by a value of the caller's: `radius` in pixels; `label` and `detail` show in its popup. */
export interface RouteCircle { lat: number; lng: number; radius: number; label: string; detail?: string }
/**
 * A point of an overlay: `label` next to it (from MARKER_LABEL_ZOOM on; `showLabel: false` keeps it to the popup),
 * `detail` in its popup. With a `key` a tap emits `markerClicked` instead of opening the popup. `interactive: false`
 * draws a small dot that takes no tap and has no popup (a track point).
 */
export interface RouteMarker { lat: number; lng: number; label: string; detail?: string; key?: string; showLabel?: boolean; interactive?: boolean }
/** One switchable overlay; drawn only while `on`. `labelsAlways` shows its labels at every zoom, not only from MARKER_LABEL_ZOOM. */
export interface RouteOverlay {
  id: string; label: string; on: boolean; markers: RouteMarker[]; attribution?: { provider: string; url: string }; labelsAlways?: boolean;
}

const FIT_PADDING: L.PointExpression = [40, 40];
/** The land of the bundled world outline, beneath every tile layer (Leaflet's tile pane is at z-index 200). */
const LAND_PANE = 'okr-land';
const LAND_PANE_Z = 150;
const LAND_COLOR = '#cfc8b8';
const SINGLE_POINT_ZOOM = 10;
const DEFAULT_CENTER_ZOOM = 13;
const CIRCLE_FIT_MAX_ZOOM = 6; // circles stand for a region, not a street
const PLACE_LABEL_ZOOM = 7; // below, the labels of a whole island group would overlap
const MARKER_LABEL_ZOOM = 4; // overlay markers are sparse (icebergs around a continent): labels from the continent view on
/** Raster and offline layers stop here (unchanged); Google layers follow their native levels up to GOOGLE_MAX_ZOOM. */
const DEFAULT_MAX_ZOOM = 16;
const GOOGLE_MAX_ZOOM = 20;
/** `googleTileError` fires at most once per map type in this interval (the caller renews the session). */
const GOOGLE_TILE_ERROR_MS = 60 * 1000;
/** `keepCenter`: how long after an input its zoom may still come (Leaflet collects wheel steps for 40 ms). */
const GESTURE_MS = 500;

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

@Component({
  selector: 'okr-route-map',
  encapsulation: ViewEncapsulation.None, // the pin markup is created by Leaflet outside the component view
  styles: [`
    okr-route-map { display: block; position: relative; overflow: hidden; width: 100%; height: 100%; min-height: 240px;
      background: var(--ion-color-light, #dfe9ef); }
    /* positioned in whole pixels by snapToPixels(): Leaflet places tiles in whole pixels relative to
       this element, so a fractional screen position (iPad landscape: x = 394.23) showed white seams */
    okr-route-map .okr-route-map-canvas { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
    .okr-route-pin { width: 44px; height: 44px; border-radius: 50%; border: 3px solid #fff; overflow: hidden;
      box-shadow: 0 1px 4px rgba(0,0,0,.35); background: var(--ion-color-medium, #8aa); cursor: pointer; box-sizing: border-box; }
    .okr-route-pin img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .okr-route-pin.selected { width: 56px; height: 56px; border-color: var(--ion-color-tertiary, #13a89e); }
    .okr-route-pin-icon { background: transparent; border: none; }
    .okr-route-place { width: 10px; height: 10px; border-radius: 50%; border: 2px solid #fff; box-sizing: border-box;
      background: var(--ion-color-primary, #1d4e89); box-shadow: 0 0 2px rgba(0,0,0,.5); }
    /* a tappable place: the small dot in the middle of a finger-sized target */
    .okr-route-place-target { width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; cursor: pointer; }
    .leaflet-tooltip.okr-route-place-label.leaflet-interactive { text-decoration: underline; text-underline-offset: 2px; }
    .leaflet-tooltip.okr-route-place-label { background: transparent; border: none; box-shadow: none; padding: 0 0 0 4px;
      font-size: 12px; font-weight: 600; color: #fff; text-shadow: 0 0 3px #000, 0 0 2px #000; }
    .leaflet-tooltip.okr-route-place-label::before { display: none; }
    .okr-route-plan-stop { width: 10px; height: 10px; border-radius: 50%; border: 2px solid #555; background: #fff; box-sizing: border-box; }
    .okr-route-plan-stop.skipped { opacity: 0.4; }
    .okr-route-leg { width: 24px; height: 24px; border-radius: 50%; background: #fff; border: 2px solid #e2531d; box-sizing: border-box;
      display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px rgba(0,0,0,.4); }
    .okr-route-leg img { width: 14px; height: 14px; display: block; }
    .okr-route-leg.planned { border: 2px dashed #555; opacity: 0.85; }
    .okr-route-map-far .okr-route-place-label { display: none; }
    .okr-route-marker { width: 12px; height: 12px; transform: rotate(45deg); border: 2px solid #1d4e89; box-sizing: border-box;
      background: #fff; box-shadow: 0 0 3px rgba(0,0,0,.6); cursor: pointer; }
    .leaflet-tooltip.okr-route-marker-label { background: transparent; border: none; box-shadow: none; padding: 0 0 0 4px;
      font-size: 11px; font-weight: 600; color: #fff; text-shadow: 0 0 3px #1d4e89, 0 0 2px #000; }
    .leaflet-tooltip.okr-route-marker-label::before { display: none; }
    .okr-route-map-world .okr-route-marker-label:not(.okr-route-marker-label-always) { display: none; }
    /* overrides the colours Leaflet sets as SVG attributes; the outline separates a small circle from the large one below
       it, the shadow separates the outline from light tiles */
    .okr-route-circle { fill: var(--ion-color-warning, #ffc409); stroke: #fff; filter: drop-shadow(0 0 1px rgba(0,0,0,.7)); }
    .okr-route-dot { width: 6px; height: 6px; border-radius: 50%; background: #fff; border: 1px solid #1d4e89; box-sizing: border-box; }
    /* Google guidelines: 16–19 px high, clear space 10 px left/right/top and 5 px below, never covered */
    okr-route-map .okr-route-map-google-logo { position: absolute; left: 10px; bottom: 5px; z-index: 1000;
      height: 18px; width: calc(18px * 105 / 22); pointer-events: none; }
    /* the attribution (bottom right) may wrap but never runs under the Google logo */
    okr-route-map.okr-route-map-google .leaflet-bottom.leaflet-right { max-width: calc(100% - 116px); }
    /* top right: above Leaflet's attribution, away from the Google logo and the zoom control (top left) */
    okr-route-map .okr-route-map-layers { position: absolute; right: 10px; top: 10px; z-index: 1000;
      width: 36px; height: 36px; padding: 0; border: none; border-radius: 50%; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      background: #fff; color: #333; box-shadow: 0 1px 5px rgba(0,0,0,.4); }
    okr-route-map .okr-route-map-layers ion-icon { font-size: 20px; }
  `],
  host: { '[class.okr-route-map-google]': 'googleLogo() !== undefined' },
  imports: [IonIcon, SvgIconPipe],
  template: `
    <div class="okr-route-map-canvas"></div>
    @if (googleLogo(); as logo) {
      <img class="okr-route-map-google-logo" [src]="logo" alt="Google Maps" />
    }
    @if (baseLayers().length > 1 || overlays().length > 0) {
      <button type="button" class="okr-route-map-layers" [attr.aria-label]="layerSwitchLabel()" [title]="layerSwitchLabel()"
        (click)="chooseBaseLayer()">
        <ion-icon src="{{ 'map' | svgIcon }}" />
      </button>
    }
  `,
})
export class RouteMap {
  public readonly route = input<[number, number][]>([]);
  public readonly pins = input<RoutePin[]>([]);
  /** [lat, lng] to centre on instead of fitting to the route and pins; undefined = fit (the default). */
  public readonly center = input<[number, number] | undefined>(undefined);
  /** The zoom used with `center` (default 13). */
  public readonly zoom = input<number | undefined>(undefined);
  /** Hold the map at `center`: a drag or zoom ends there again. Read when the map is created. */
  public readonly keepCenter = input(false);
  /** Limits of the zoom within those of the layer shown: they narrow what it can draw, never widen it. Default: the layer's own. */
  public readonly minZoom = input<number | undefined>(undefined);
  public readonly maxZoom = input<number | undefined>(undefined);
  public readonly selectedKey = input<string | undefined>(undefined);
  /** One source or several stacked layers (e.g. an offline overview plus detail tiles from a higher zoom on). */
  public readonly tiles = input<TileSource | TileSource[] | undefined>(undefined);
  public readonly places = input<RoutePlace[]>([]);
  /** The base layers to choose from; when empty, `tiles` is drawn (other users of the map). */
  public readonly baseLayers = input<RouteBaseLayer[]>([]);
  /** The chosen base layer; an unknown or missing id draws the first option. */
  public readonly selectedBaseId = model<string | undefined>(undefined);
  /** The header of the layer ActionSheet (i18n from the caller). */
  public readonly layerSwitchLabel = input('');
  /** The viewport copyright of the Google layer (fetched by the caller), shown while a Google option is selected. */
  public readonly googleAttribution = input('');
  /** Switchable marker layers above the base layer (spec 2.122). */
  public readonly overlays = input<RouteOverlay[]>([]);
  /** The whole trip plan as a faint dashed line behind the route (1.234), [lat, lng]. */
  public readonly planBehind = input<[number, number][]>([]);
  /** The part of the plan still ahead, from the latest position on (1.234), [lat, lng]. */
  public readonly planAhead = input<[number, number][]>([]);
  /** The planned stops (1.234). */
  public readonly planStops = input<RoutePlanStop[]>([]);
  /** The transport of each leg, an icon halfway along it (drawn above the lines, below the pins). */
  public readonly legIcons = input<RouteLegIcon[]>([]);
  /** Circles sized by their radius, above the base layer. */
  public readonly circles = input<RouteCircle[]>([]);
  /** The user switched an overlay in the layer ActionSheet (its id); the caller flips `on`. */
  public readonly overlayToggled = output<string>();
  public readonly pinClicked = output<string>();
  /** A place with a `key` was tapped. */
  public readonly placeClicked = output<string>();
  /** An overlay marker with a `key` was tapped (its key). */
  public readonly markerClicked = output<string>();
  /** After every pan or zoom: what the map shows (e.g. to save it as an offline area). */
  public readonly viewChanged = output<MapView>();
  /** Only with `keepCenter` and a `center`: the user zoomed the map, to this zoom. */
  public readonly zoomedByUser = output<number>();
  /**
   * A tile of the selected Google layer failed to load (e.g. the session expired, design §1): at most once per 60 s per
   * map type, so the caller can renew the session once instead of on every broken tile.
   */
  public readonly googleTileError = output<'roadmap' | 'satellite'>();

  private readonly el = inject(ElementRef<HTMLElement>);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly env = inject(ENV);

  protected readonly selectedBase = computed(() => {
    const layers = this.baseLayers();
    const id = this.selectedBaseId();
    return layers.find((l) => l.id === id) ?? layers[0];
  });
  /** What the map draws: the selected base layer, else `tiles`. */
  private readonly activeSources = computed<TileSource[]>(() => {
    if (this.baseLayers().length > 0) return this.selectedBase()?.sources ?? [];
    const tiles = this.tiles();
    return tiles === undefined ? [] : Array.isArray(tiles) ? tiles : [tiles];
  });
  protected readonly googleLogo = computed(() => {
    const type = this.selectedBase()?.googleType;
    return type ? googleMapsLogoUrl(type) : undefined;
  });
  private defaultPrefix: string | false = false;
  private leaflet?: typeof L;
  private vectorLib?: typeof ProtomapsLeaflet;
  private vectorLoading = false;
  private map?: L.Map;
  private tileLayers: L.TileLayer[] = [];
  private overlay?: L.LayerGroup;
  private markerLayer?: L.LayerGroup;
  private circleLayer?: L.LayerGroup;
  private lastCirclePoints: [number, number][] = [];
  private lastCirclesKey = '';
  private overlayAttributions: string[] = [];
  private resizeObserver?: ResizeObserver;
  private lastPoints: L.LatLngExpression[] = [];
  private lastPointsKey = '';
  private lastTilesKey: string | undefined;
  private snapFrames = 0;
  private snapHandle?: number;
  private lastSnap = '';
  private destroyed = false;
  // keepCenter, see holdCenter()
  private holding = false;
  private ownMove = false;
  private gestureZoom?: number;
  private pinchZoom?: number;
  private gestureTimer?: ReturnType<typeof setTimeout>;
  private readonly gestureListeners = new AbortController();
  private readonly lastGoogleTileError: Record<'roadmap' | 'satellite', number> = { roadmap: 0, satellite: 0 };

  public constructor() {
    afterNextRender(() => void this.init());
    effect(() => {
      // re-render whenever an input changes (read all of them here so the effect tracks them)
      const state = { route: this.route(), pins: this.pins(), selected: this.selectedKey(), tiles: this.activeSources(), places: this.places() };
      // the plan is read in render(); read here too so the effect redraws when it changes
      void [this.planBehind(), this.planAhead(), this.planStops(), this.legIcons()];
      if (this.map) this.render(state.route, state.pins, state.selected, state.tiles, state.places);
    });
    effect(() => {
      const center = this.center();
      const zoom = this.zoom();
      const map = this.map;
      if (map && center) this.moveOurselves(() => map.setView(center, zoom ?? DEFAULT_CENTER_ZOOM, { animate: false }));
    });
    effect(() => {
      const google = this.selectedBase()?.googleType !== undefined;
      const copyright = this.googleAttribution();
      if (this.map) this.updateAttribution(google, copyright);
    });
    effect(() => {
      const overlays = this.overlays();
      if (this.map) this.renderOverlays(overlays);
    });
    effect(() => {
      const circles = this.circles();
      if (this.map) this.renderCircles(circles);
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true; // an init still waiting for Leaflet must not create a map afterwards
      if (this.snapHandle !== undefined) cancelAnimationFrame(this.snapHandle);
      this.resizeObserver?.disconnect();
      this.gestureListeners.abort();
      clearTimeout(this.gestureTimer);
      this.map?.remove();
      this.map = undefined;
    });
  }

  private async init(): Promise<void> {
    if (!this.leaflet) {
      // leaflet is CJS: the production chunk exposes it only as `default`, dev serve as named exports
      const mod = await loadLeaflet();
      this.leaflet = (mod as { default?: typeof L }).default ?? mod;
    }
    const container = (this.el.nativeElement as HTMLElement).querySelector('.okr-route-map-canvas') as HTMLElement | null;
    if (this.destroyed || !container || this.map) return;
    this.snapToPixels(container);
    this.holding = this.keepCenter();
    this.map = this.leaflet.map(container, {
      zoomControl: true, attributionControl: true,
      // held: every zoom ends within its call (holdCenter relies on it), and no box zooms to another place
      ...(this.holding ? { zoomAnimation: false, boxZoom: false } : {}),
    });
    if (this.holding) this.holdCenter(this.map, container);
    this.map.on('moveend', () => this.emitView());
    this.map.on('zoomend', () => this.markFar());
    void this.addLand(this.leaflet, this.map);
    this.overlay = this.leaflet.layerGroup().addTo(this.map);
    this.markerLayer = this.leaflet.layerGroup().addTo(this.map);
    this.circleLayer = this.leaflet.layerGroup().addTo(this.map);
    const prefix = this.map.attributionControl?.options.prefix;
    this.defaultPrefix = typeof prefix === 'string' ? prefix : false;
    this.updateAttribution(this.selectedBase()?.googleType !== undefined, this.googleAttribution());
    this.render(this.route(), this.pins(), this.selectedKey(), this.activeSources(), this.places());
    this.renderOverlays(this.overlays());
    this.renderCircles(this.circles()); // after render(): whether it fits depends on the route and pins
    if (this.center()) this.fit();
    this.settleSnap(container);
    // the container may still be animating or change with the layout (A/B): keep Leaflet's size in sync
    // Ionic hides a page that stays in the stack (size 0) and shows it again on «back»: refit then,
    // otherwise the map keeps the zoom it had at size 0 (device check plan 3).
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.map || !this.snapToPixels(container)) return;
      this.map.invalidateSize();
      this.fit();
      this.settleSnap(container);
    });
    this.resizeObserver.observe(this.el.nativeElement as HTMLElement);
  }

  /**
   * Aligns the Leaflet container to whole CSS pixels on the screen: offset by the fraction of the host's
   * position, size rounded down. Returns false while the host is hidden (size 0, e.g. a page kept in
   * Ionic's stack). Device check plan 3: tile seams only in iPad landscape, where the host sat at x = 394.23.
   */
  private snapToPixels(canvas: HTMLElement): boolean {
    const host = (this.el.nativeElement as HTMLElement).getBoundingClientRect();
    if (host.width === 0 || host.height === 0) return false;
    const left = Math.ceil(host.left) - host.left;
    const top = Math.ceil(host.top) - host.top;
    const snap = `${left}|${top}|${Math.floor(host.width - left)}|${Math.floor(host.height - top)}`;
    if (snap === this.lastSnap) return true;
    this.lastSnap = snap;
    canvas.style.left = `${left}px`;
    canvas.style.top = `${top}px`;
    canvas.style.width = `${Math.floor(host.width - left)}px`;
    canvas.style.height = `${Math.floor(host.height - top)}px`;
    return true;
  }

  /**
   * Re-measures for ~1.5 s (90 frames): the page slides in with a transform, so the first measurement
   * sees a moving position, and a pure move (no size change) never reaches the ResizeObserver. Device
   * check plan 3: seams stayed until the iPad was rotated once.
   */
  private settleSnap(canvas: HTMLElement): void {
    this.snapFrames = 90;
    if (this.snapHandle !== undefined) return;
    const tick = (): void => {
      const before = this.lastSnap;
      if (this.snapToPixels(canvas) && this.lastSnap !== before) this.map?.invalidateSize();
      this.snapFrames -= 1;
      this.snapHandle = this.snapFrames > 0 ? requestAnimationFrame(tick) : undefined;
    };
    this.snapHandle = requestAnimationFrame(tick);
  }

  private render(
    route: [number, number][], pins: RoutePin[], selected: string | undefined, sources: TileSource[], places: RoutePlace[],
  ): void {
    const Lf = this.leaflet;
    const map = this.map;
    if (!Lf || !map || !this.overlay) return;

    // rebuild the tile layer only when the source changes — not on every data change (no flicker)
    // Google follows its native levels (beyond z16); every other source keeps the fixed limit
    const layerMaxZoom = this.selectedBase()?.googleType
      ? Math.min(GOOGLE_MAX_ZOOM, Math.max(DEFAULT_MAX_ZOOM, ...sources.map((t) => t.maxNativeZoom)))
      : DEFAULT_MAX_ZOOM;
    // limits on the layers, not on the map: Leaflet's map options would replace the layer's own limit
    const maxZoom = Math.min(layerMaxZoom, this.maxZoom() ?? layerMaxZoom);
    const minZoom = this.minZoom();
    const underlay = this.baseLayers().length > 0 ? this.selectedBase()?.underlay ?? [] : [];
    const keyOf = (t: TileSource): string => `${t.kind ?? 'raster'}|${t.urlTemplate}|${t.minZoom ?? ''}|${t.minNativeZoom ?? ''}|${t.maxNativeZoom}|${t.bounds?.join(',') ?? ''}`;
    const tilesKey = `${minZoom ?? ''}-${maxZoom}#` + underlay.map(keyOf).join(';') + '#' + sources.map(keyOf).join(';');
    const needsVector = [...underlay, ...sources].some((t) => t.kind === 'vector');
    if (needsVector && !this.vectorLib) void this.loadVector(); // renders again once loaded
    if (tilesKey !== this.lastTilesKey && (!needsVector || this.vectorLib)) {
      this.lastTilesKey = tilesKey;
      const googleType = this.selectedBase()?.googleType;
      // a layer with a lower limit zooms the map out
      this.moveOurselves(() => {
        for (const layer of this.tileLayers) layer.remove();
        // added in order, so the underlay lies beneath; it is never Google and reports no Google tile errors
        const make = (t: TileSource, google: typeof googleType): L.TileLayer => {
          const bounds = t.bounds ? Lf.latLngBounds([t.bounds[1], t.bounds[0]], [t.bounds[3], t.bounds[2]]) : undefined;
          if (t.kind === 'vector' && this.vectorLib) {
            const vector = vectorTileLayer(this.vectorLib, t, bounds);
            if (minZoom !== undefined) vector.options.minZoom = minZoom;
            return vector.addTo(map);
          }
          const layer = this.rasterLayer(Lf, google !== undefined, t.urlTemplate, {
            maxNativeZoom: t.maxNativeZoom, maxZoom, attribution: t.attribution, errorTileUrl: TRANSPARENT_TILE,
            ...(t.minZoom !== undefined || minZoom !== undefined ? { minZoom: Math.max(t.minZoom ?? 0, minZoom ?? 0) } : {}),
            ...(t.minNativeZoom !== undefined ? { minNativeZoom: t.minNativeZoom } : {}),
            ...(bounds ? { bounds } : {}),
          });
          if (google) layer.on('tileerror', () => this.onGoogleTileError(google));
          return layer.addTo(map);
        };
        this.tileLayers = [...underlay.map((t) => make(t, undefined)), ...sources.map((t) => make(t, googleType))];
      });
      // the layer before may have drawn less than `zoom`
      if (this.holding) untracked(() => { if (this.center()) this.fit(); });
    }

    this.overlay.clearLayers();
    // draw order (1.234): the whole plan faint behind, the real route, the plan still ahead, then the planned stops
    const planBehind = this.planBehind();
    const planAhead = this.planAhead();
    const planStops = this.planStops();
    if (planBehind.length > 1) {
      Lf.polyline(planBehind, { color: '#555', weight: 2, dashArray: '4 6', opacity: 0.35, interactive: false }).addTo(this.overlay);
    }
    if (route.length > 1) {
      Lf.polyline(route, { color: '#e2531d', weight: 3, dashArray: '6 6', opacity: 0.9 }).addTo(this.overlay);
    }
    if (planAhead.length > 1) {
      Lf.polyline(planAhead, { color: '#555', weight: 2, dashArray: '4 6', opacity: 0.9, interactive: false }).addTo(this.overlay);
    }
    for (const stop of planStops) {
      const icon = Lf.divIcon({
        className: 'okr-route-pin-icon', html: `<div class="okr-route-plan-stop${stop.skipped ? ' skipped' : ''}"></div>`,
        iconSize: [10, 10], iconAnchor: [5, 5],
      });
      const popup = `<strong>${escapeHtml(stop.label)}</strong>${stop.detail ? `<br>${escapeHtml(stop.detail)}` : ''}`;
      Lf.marker([stop.lat, stop.lng], { icon, keyboard: false, zIndexOffset: -500 }).bindPopup(popup).addTo(this.overlay);
    }
    for (const leg of this.legIcons()) {
      const icon = Lf.divIcon({
        className: 'okr-route-pin-icon',
        html: `<div class="okr-route-leg${leg.planned ? ' planned' : ''}" title="${escapeHtml(leg.label)}"><img src="${escapeHtml(leg.iconUrl)}" alt="${escapeHtml(leg.label)}"></div>`,
        iconSize: [24, 24], iconAnchor: [12, 12],
      });
      Lf.marker([leg.lat, leg.lng], { icon, interactive: false, keyboard: false, zIndexOffset: -200 }).addTo(this.overlay);
    }
    const placeIcon = Lf.divIcon({ className: 'okr-route-pin-icon', html: '<div class="okr-route-place"></div>', iconSize: [10, 10], iconAnchor: [5, 5] });
    const placeLinkIcon = Lf.divIcon({
      className: 'okr-route-pin-icon', html: '<div class="okr-route-place-target"><div class="okr-route-place"></div></div>', iconSize: [32, 32], iconAnchor: [16, 16],
    });
    for (const place of places) {
      const key = place.key;
      const marker = Lf.marker([place.lat, place.lng], {
        icon: key ? placeLinkIcon : placeIcon, interactive: !!key, keyboard: !!key, alt: place.name, zIndexOffset: -1000,
      }).bindTooltip(escapeHtml(place.name), {
        permanent: true, direction: 'right', offset: [4, 0], className: 'okr-route-place-label', interactive: !!key,
      });
      // the label hands its taps on to the marker
      if (key) marker.on('click', () => this.placeClicked.emit(key));
      marker.addTo(this.overlay);
    }
    this.markFar();
    for (const pin of pins) {
      const isSelected = pin.key === selected;
      const size = isSelected ? 56 : 44;
      const inner = pin.thumbnailUrl ? `<img src="${escapeHtml(pin.thumbnailUrl)}" alt="${escapeHtml(pin.label)}">` : '';
      const icon = Lf.divIcon({
        className: 'okr-route-pin-icon',
        html: `<div class="okr-route-pin${isSelected ? ' selected' : ''}" title="${escapeHtml(pin.label)}">${inner}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });
      Lf.marker([pin.lat, pin.lng], { icon, zIndexOffset: isSelected ? 1000 : 0 })
        .on('click', () => this.pinClicked.emit(pin.key))
        .addTo(this.overlay);
    }

    // refit only when the points change: a selection change or a sync of unrelated data must not
    // throw away the user's own pan and zoom
    const points: [number, number][] = [...route, ...pins.map((p) => [p.lat, p.lng] as [number, number]), ...planBehind];
    const pointsKey = JSON.stringify(points);
    if (pointsKey !== this.lastPointsKey) {
      this.lastPointsKey = pointsKey;
      this.lastPoints = points;
      if (!this.center()) this.fit();
    }
  }

  /** The markers of the overlays that are on, and their attributions; the route, pins and view stay as they are. */
  private renderOverlays(overlays: RouteOverlay[]): void {
    const Lf = this.leaflet;
    const map = this.map;
    if (!Lf || !map || !this.markerLayer) return;
    this.markerLayer.clearLayers();
    const icon = Lf.divIcon({ className: 'okr-route-pin-icon', html: '<div class="okr-route-marker"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });
    const dot = Lf.divIcon({ className: 'okr-route-pin-icon', html: '<div class="okr-route-dot"></div>', iconSize: [6, 6], iconAnchor: [3, 3] });
    const shown = overlays.filter((o) => o.on);
    for (const overlay of shown) {
      const labelClass = overlay.labelsAlways ? 'okr-route-marker-label okr-route-marker-label-always' : 'okr-route-marker-label';
      for (const m of overlay.markers) {
        const passive = m.interactive === false;
        const marker = Lf.marker([m.lat, m.lng], {
          icon: passive ? dot : icon, interactive: !passive, keyboard: m.key !== undefined, zIndexOffset: -500, title: passive ? '' : m.label,
        });
        if (m.showLabel !== false) {
          marker.bindTooltip(escapeHtml(m.label), { permanent: true, direction: 'right', offset: passive ? [3, 0] : [6, 0], className: labelClass });
        }
        const key = m.key;
        if (passive) { /* a track point: no tap */ }
        else if (key !== undefined) marker.on('click', () => this.markerClicked.emit(key));
        else marker.bindPopup(`<strong>${escapeHtml(m.label)}</strong>${m.detail ? `<br>${escapeHtml(m.detail)}` : ''}`);
        marker.addTo(this.markerLayer);
      }
    }
    const control = map.attributionControl;
    if (!control) return;
    for (const text of this.overlayAttributions) control.removeAttribution(text);
    this.overlayAttributions = shown.flatMap((o) => o.attribution
      ? [`<a href="${escapeHtml(o.attribution.url)}" target="_blank" rel="noopener">${escapeHtml(o.attribution.provider)}</a>`] : []);
    for (const text of this.overlayAttributions) control.addAttribution(text);
  }

  /** The circles; the view follows them only when nothing else sets it and their places changed. */
  private renderCircles(circles: RouteCircle[]): void {
    const Lf = this.leaflet;
    if (!Lf || !this.map || !this.circleLayer) return;
    this.circleLayer.clearLayers();
    for (const c of circleDrawOrder(circles)) {
      Lf.circleMarker([c.lat, c.lng], { radius: c.radius, weight: 2, fillOpacity: 0.8, className: 'okr-route-circle' })
        .bindPopup(`<strong>${escapeHtml(c.label)}</strong>${c.detail ? `<br>${escapeHtml(c.detail)}` : ''}`)
        .addTo(this.circleLayer);
    }
    const circlesKey = circleFitKey(circles);
    if (circlesKey === this.lastCirclesKey) return;
    this.lastCirclesKey = circlesKey;
    this.lastCirclePoints = circles.map((c) => [c.lat, c.lng]);
    // untracked: the effect above redraws for the circles only
    untracked(() => { if (!this.center() && this.lastPoints.length === 0) this.fit(); });
  }

  /**
   * The land of the bundled world outline in its own pane beneath the tiles, on the map's sea-coloured background: the
   * map is never empty — before the first tile arrives, offline without downloads, and at every zoom.
   */
  private async addLand(Lf: typeof L, map: L.Map): Promise<void> {
    const rings = landRings(await loadWorldOutline().catch(() => ''));
    if (this.map !== map || rings.length === 0) return; // destroyed meanwhile
    const pane = map.createPane(LAND_PANE);
    pane.style.zIndex = String(LAND_PANE_Z);
    pane.style.pointerEvents = 'none';
    Lf.polygon(rings.map((ring) => [ring]), {
      pane: LAND_PANE, renderer: Lf.svg({ pane: LAND_PANE }), interactive: false, stroke: false, fillColor: LAND_COLOR, fillOpacity: 1,
    }).addTo(map);
  }

  /** Google tiles in an iOS app with its own key are requested with the app's bundle id; every other tile is a plain image. */
  private rasterLayer(Lf: typeof L, google: boolean, url: string, options: L.TileLayerOptions): L.TileLayer {
    const services = this.env.services;
    if (!google || !usesIosMapsKey(services)) return Lf.tileLayer(url, options);
    class IosGoogleTiles extends Lf.TileLayer {
      protected override createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
        const tile = googleTileImage(this.getTileUrl(coords), () => googleMapsHeaders(services), (error) => done(error, tile));
        return tile;
      }
    }
    return new IosGoogleTiles(url, options);
  }

  /** While a Google layer is shown, its viewport copyright replaces Leaflet's prefix; otherwise the prefix is restored. */
  private updateAttribution(google: boolean, copyright: string): void {
    const control = this.map?.attributionControl;
    if (!control) return;
    control.setPrefix(google ? escapeHtml(copyright) : this.defaultPrefix);
  }

  /**
   * The ActionSheet with the base layers, the current one checked, and the overlays as toggles; a base choice goes to
   * `selectedBaseId`, an overlay to `overlayToggled`.
   */
  protected async chooseBaseLayer(): Promise<void> {
    const layers = this.baseLayers();
    const current = this.selectedBase()?.id;
    const imgixBaseUrl = this.env.services.imgixBaseUrl;
    const options = createActionSheetOptions(this.layerSwitchLabel());
    for (const layer of layers) {
      options.buttons.push(createActionSheetButton(`baselayer.${layer.id}`, layer.label, imgixBaseUrl,
        layer.id === current ? 'checkbox-circle' : 'radio-button-off'));
    }
    const overlays = this.overlays();
    for (const overlay of overlays) {
      options.buttons.push(createActionSheetButton(`overlay.${overlay.id}`, overlay.label, imgixBaseUrl, overlay.on ? 'checkbox' : 'square'));
    }
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss<{ action?: string }>();
    const action = data?.action ?? '';
    if (action.startsWith('overlay.')) {
      const overlayId = action.slice('overlay.'.length);
      if (overlays.some((o) => o.id === overlayId)) this.overlayToggled.emit(overlayId);
      return;
    }
    const id = action.replace(/^baselayer\./, '');
    if (id && id !== current && layers.some((l) => l.id === id)) this.selectedBaseId.set(id);
  }

  private onGoogleTileError(type: 'roadmap' | 'satellite'): void {
    const now = Date.now();
    if (now - this.lastGoogleTileError[type] < GOOGLE_TILE_ERROR_MS) return;
    this.lastGoogleTileError[type] = now;
    this.googleTileError.emit(type);
  }

  /** Place labels only from PLACE_LABEL_ZOOM on, marker labels from MARKER_LABEL_ZOOM (classes on the container, no re-render). */
  private markFar(): void {
    if (!this.map) return;
    const zoom = this.map.getZoom();
    this.map.getContainer().classList.toggle('okr-route-map-far', zoom < PLACE_LABEL_ZOOM);
    this.map.getContainer().classList.toggle('okr-route-map-world', zoom < MARKER_LABEL_ZOOM);
  }

  private emitView(): void {
    const map = this.map;
    if (!map) return;
    const b = map.getBounds();
    this.viewChanged.emit({ bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], zoom: map.getZoom() });
  }

  /** protomaps-leaflet only when a vector layer is shown; it extends the global `L.GridLayer`. */
  private async loadVector(): Promise<void> {
    if (this.vectorLib || this.vectorLoading || !this.leaflet) return;
    this.vectorLoading = true;
    try {
      this.vectorLib = await loadVectorTiles(this.leaflet);
      this.render(this.route(), this.pins(), this.selectedKey(), this.activeSources(), this.places());
    } finally {
      this.vectorLoading = false;
    }
  }

  /**
   * `keepCenter`. Leaflet does not say who zoomed: `moveend` and `zoomend` fire for the map's own `setView`, for a resize
   * and for a layer's limit too. So an input on the map (wheel, click or tap, key, the end of a pinch) marks a gesture
   * with the zoom before it, and the next `moveend` reports the zoom if it differs from that. An input that does not zoom
   * is harmless: its mark expires, and a move of our own sets the mark to the zoom it ends at (`moveOurselves`), so it is
   * never reported, while a wheel step still waiting in Leaflet is. Without zoom animation each move ends within its call.
   *
   * The listeners run in the capture phase: before Leaflet zooms, and although the zoom buttons stop their clicks. A
   * double tap is two clicks; iOS sends no `dblclick`.
   */
  private holdCenter(map: L.Map, container: HTMLElement): void {
    const options = { capture: true, passive: true, signal: this.gestureListeners.signal };
    const mark = (): void => this.markGesture(map.getZoom());
    container.addEventListener('wheel', mark, options);
    container.addEventListener('click', mark, options);
    container.addEventListener('dblclick', mark, options);
    container.addEventListener('keydown', mark, options);
    container.addEventListener('touchstart', (event) => {
      if (event.touches.length === 1) this.pinchZoom = undefined; // the end of a pinch got lost
      else if (event.touches.length === 2) this.pinchZoom = map.getZoom();
    }, options);
    const endPinch = (): void => {
      if (this.pinchZoom === undefined) return;
      this.markGesture(this.pinchZoom);
      this.pinchZoom = undefined;
    };
    container.addEventListener('touchend', endPinch, options);
    container.addEventListener('touchcancel', endPinch, options);
    map.on('moveend', () => this.returnToCenter(map));
  }

  /** The next zoom that differs from `zoom` is the user's, for a moment. */
  private markGesture(zoom: number): void {
    this.gestureZoom = zoom;
    clearTimeout(this.gestureTimer);
    this.gestureTimer = setTimeout(() => { this.gestureZoom = undefined; }, GESTURE_MS);
  }

  /** The end of any move that is not ours: back to the centre, and the zoom to the caller if the user changed it. */
  private returnToCenter(map: L.Map): void {
    const center = this.center();
    if (!center || this.ownMove || this.pinchZoom !== undefined) return; // during a pinch the zoom is a fraction
    const zoom = map.getZoom();
    const byUser = this.gestureZoom !== undefined && zoom !== this.gestureZoom;
    this.moveOurselves(() => map.setView(center, zoom, { animate: false }));
    if (byUser) this.zoomedByUser.emit(zoom);
  }

  /** A move of the map's own: never reported as the user's. Without `keepCenter` it only calls `move`. */
  private moveOurselves(move: () => void): void {
    if (!this.holding) {
      move();
      return;
    }
    this.ownMove = true;
    try {
      move();
    } finally {
      this.ownMove = false;
      const zoom = this.map?.getZoom();
      if (this.gestureZoom !== undefined) this.gestureZoom = zoom;
      if (this.pinchZoom !== undefined) this.pinchZoom = zoom;
    }
  }

  private fit(): void {
    this.moveOurselves(() => this.fitView());
  }

  private fitView(): void {
    const Lf = this.leaflet;
    if (!Lf || !this.map) return;
    // a map built while hidden (a modal before it is presented, a page kept in Ionic's stack) has size 0: fitting
    // then throws on an invalid LatLng and aborts the setup; the ResizeObserver refits once it has a size
    const container = this.map.getContainer();
    if (container.clientWidth === 0 || container.clientHeight === 0) return;
    const center = this.center();
    const points = this.lastPoints;
    // Leaflet keeps the size 0 it measured until the map has a view (invalidateSize ignores a map without one), so a
    // map built hidden would wait for ever: give it a first view, then let it measure again
    const size = this.map.getSize();
    if (size.x === 0 || size.y === 0) {
      this.map.setView(center ?? points[0] ?? [-60, -62], this.zoom() ?? DEFAULT_CENTER_ZOOM, { animate: false });
      this.map.invalidateSize();
    }
    if (center) {
      this.map.setView(center, this.zoom() ?? DEFAULT_CENTER_ZOOM, { animate: false });
      return;
    }
    if (points.length > 1) this.map.fitBounds(Lf.latLngBounds(points), { padding: FIT_PADDING });
    else if (points.length === 1) this.map.setView(points[0], SINGLE_POINT_ZOOM);
    else if (this.lastCirclePoints.length > 0) {
      this.map.fitBounds(Lf.latLngBounds(this.lastCirclePoints), { padding: FIT_PADDING, maxZoom: CIRCLE_FIT_MAX_ZOOM });
    }
    else this.map.setView([-60, -62], 3); // nothing yet: the route area (spec §9.4)
  }
}
