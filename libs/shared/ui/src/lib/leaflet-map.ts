import { Component, DestroyRef, ElementRef, PLATFORM_ID, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { IonIcon } from '@ionic/angular';
import type * as L from 'leaflet';
import { loadLeaflet } from './leaflet-loader';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { isBrowser } from '@okr/shared-util-angular';
import { pinHtml } from '@okr/shared-util-core';

export interface GeoCoordinates {
  lat: number;
  lng: number;
}

export interface MapMarker extends GeoCoordinates {
  title?: string;
  what3words?: string;
  distance?: number; // distance in km from a reference point
  inRoute?: boolean; // with `route`: false keeps this pin off the polyline (default: on it)
  id?: string; // caller's key, handed back with markerClick
  imageUrl?: string; // a small thumbnail on the pin (http(s) or data:image); with it the pin shows `pinIconUrl`
}

/**
 * The tile source of an `okr-leaflet-map`: the swisstopo map (default), swisstopo's aerial photos
 * (SWISSIMAGE, 10 cm, Switzerland only), OpenStreetMap, or a custom source
 * (e.g. the travel journal's own or offline tiles, spec 1.113 §9.4).
 */
export type LeafletTiles = 'swisstopo' | 'swissimage' | 'osm' | { url: string; attribution: string; maxZoom?: number };

interface TileSource { url: string; attribution: string; maxZoom: number }

const TILE_SOURCES: Record<'swisstopo' | 'swissimage' | 'osm', TileSource> = {
  swisstopo: {
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg',
    attribution: '© swisstopo',
    maxZoom: 19,
  },
  swissimage: {
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
    attribution: '© swisstopo',
    maxZoom: 20, // the service answers 400 from z21 on
  },
  osm: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap',
    maxZoom: 19,
  },
};

function tileSourceOf(tiles: LeafletTiles): TileSource {
  if (typeof tiles === 'string') return TILE_SOURCES[tiles] ?? TILE_SOURCES.swisstopo;
  return { url: tiles.url, attribution: tiles.attribution, maxZoom: tiles.maxZoom ?? 19 };
}

const FIT_PADDING: [number, number] = [40, 40];
const MAX_FIT_ZOOM = 16;
function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
const PIN_STYLE_ID = 'okr-map-view-pin-styles';


/**
 * An inline Leaflet map with labelled pins, optionally connected by a polyline (`route`).
 * Leaflet itself is loaded with a dynamic `import()` on first render, so importing this component
 * statically does NOT pull Leaflet into the importer's chunk (see the `lazy-loading` skill).
 * On the swisstopo map a button (top right) switches to the aerial photo and back (`layerSwitch`).
 * The host has no intrinsic height: give it one (the parent's height, or an explicit one).
 */
@Component({
  selector: 'okr-leaflet-map',
  standalone: true,
  styles: [`
    :host { display: block; position: relative; width: 100%; height: 100%; }
    .okr-leaflet-map { width: 100%; height: 100%; }
    /* same look as the layer button of okr-route-map; z-index: above Leaflet's own controls */
    .layer-switch { position: absolute; right: 10px; top: 10px; z-index: 1000;
      width: 36px; height: 36px; padding: 0; border: none; border-radius: 50%; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      background: #fff; color: #333; box-shadow: 0 1px 5px rgba(0,0,0,.4); }
    .layer-switch ion-icon { font-size: 20px; }
  `],
  imports: [IonIcon, SvgIconPipe],
  template: `
    <div #mapContainer class="okr-leaflet-map"></div>
    @if (canSwitch()) {
      <button type="button" class="layer-switch" [attr.aria-label]="switchLabel()" [title]="switchLabel()" (click)="toggleAerial()">
        <ion-icon src="{{ (aerial() ? 'map' : 'image') | svgIcon }}" aria-hidden="true" />
      </button>
    }
  `,
})
export class LeafletMap {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly container = viewChild.required<ElementRef<HTMLElement>>('mapContainer');

  // inputs
  public markers = input<MapMarker[]>([]);
  public route = input(false); // draw a polyline through the markers in input order
  public tiles = input<LeafletTiles>('swisstopo');
  public layerSwitch = input(true); // offer the aerial photo; only with the `swisstopo` tiles
  public zoom = input(15); // zoom when a single marker is shown
  public fallbackLabel = input(''); // pin label of a marker without a title
  public pinIconUrl = input(''); // icon above an image pin's thumbnail (e.g. the 'location' svgIcon url)
  public draggable = input(false); // pins can be dragged (single pin: `pinMove`) and a map click reports `mapClick`
  public emptyView = input<(GeoCoordinates & { zoom: number }) | undefined>(undefined); // view while there is no pin
  /** a view the caller controls (e.g. an editor): shown as given, pins are never fitted, and every pan/zoom reports `viewChange` */
  public view = input<(GeoCoordinates & { zoom: number }) | undefined>(undefined);
  /** with `view`: the centre stays where it is; the map only zooms (around its centre) */
  public fixedCenter = input(false);

  // outputs
  public markerClick = output<MapMarker>();
  public pinMove = output<GeoCoordinates>(); // a single pin was dropped (6 decimals)
  public mapClick = output<GeoCoordinates>(); // the map was clicked while `draggable`
  public viewChange = output<GeoCoordinates & { zoom: number }>(); // with `view`: the map was moved or zoomed (6 decimals)

  private readonly i18n = inject(I18nService).translateAll({
    showAerial: '@shared/ui.mapLayer.showAerial',
    showMap: '@shared/ui.mapLayer.showMap',
  });
  /** the user's choice on this map; it only counts while the switch is offered */
  protected readonly aerial = signal(false);
  protected readonly canSwitch = computed(() => this.layerSwitch() && this.tiles() === 'swisstopo');
  protected readonly switchLabel = computed(() => this.aerial() ? this.i18n.showMap() : this.i18n.showAerial());
  private readonly shownTiles = computed<LeafletTiles>(() => this.canSwitch() && this.aerial() ? 'swissimage' : this.tiles());

  private leaflet?: typeof import('leaflet');
  private readonly map = signal<L.Map | undefined>(undefined);
  private tileLayer?: L.TileLayer;
  private markerLayer?: L.LayerGroup;
  private destroyed = false;
  /** the coordinates last fitted — a re-emission with the same pins keeps the user's pan/zoom */
  private fittedKey = '';
  /** the container size the last fit was computed for */
  private fittedSize = { width: 0, height: 0 };
  /** bumped when the container settles at a size different from the one the last fit used */
  private readonly resized = signal(0);
  private resizeObserver?: ResizeObserver;

  constructor() {
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.resizeObserver?.disconnect();
      this.map()?.remove();
    });

    // create the map once the container is in the DOM
    effect(() => {
      const el = this.container().nativeElement;
      if (!isBrowser(this.platformId) || this.map()) return;
      void this.initMap(el);
    });

    // tiles: (re)attach the tile layer
    effect(() => {
      const map = this.map();
      const source = tileSourceOf(this.shownTiles());
      if (!map || !this.leaflet) return;
      this.tileLayer?.remove();
      this.tileLayer = this.leaflet.tileLayer(source.url, { maxZoom: source.maxZoom, attribution: source.attribution }).addTo(map);
    });

    // a controlled view: shown when it differs from the map's (its own moveend reports the same view back)
    effect(() => {
      const map = this.map();
      const view = this.view();
      if (!map || !view) return;
      // a map without a view yet has no centre (getCenter throws)
      if (!(map as unknown as { _loaded?: boolean })._loaded) { map.setView([view.lat, view.lng], view.zoom); return; }
      const center = map.getCenter();
      if (round6(center.lat) !== round6(view.lat) || round6(center.lng) !== round6(view.lng) || map.getZoom() !== view.zoom) {
        map.setView([view.lat, view.lng], view.zoom);
      }
    });

    // a fixed centre: no panning, zooming keeps the centre (Leaflet reads these options at every zoom)
    effect(() => {
      const map = this.map();
      const fixed = this.fixedCenter();
      if (!map) return;
      if (fixed) map.dragging.disable(); else map.dragging.enable();
      const zoomAround = fixed ? 'center' : true;
      map.options.scrollWheelZoom = zoomAround;
      map.options.touchZoom = zoomAround;
      map.options.doubleClickZoom = zoomAround;
    });

    // markers / route: re-render — read every signal before the early return
    effect(() => {
      const map = this.map();
      const markers = this.markers();
      const route = this.route();
      const zoom = this.zoom();
      const fallback = this.fallbackLabel();
      this.draggable();
      this.emptyView();
      this.resized();
      if (!map || !this.leaflet) return;
      this.renderMarkers(this.leaflet, map, markers, route, zoom, fallback);
    });
  }

  protected toggleAerial(): void {
    this.aerial.update(on => !on);
  }

  private async initMap(el: HTMLElement): Promise<void> {
    if (!this.leaflet) {
      // leaflet is CJS: the production (esbuild) chunk exposes it only as `default`,
      // while dev serve (vite prebundling) exposes named exports — unwrap to support both.
      const mod = await loadLeaflet();
      this.leaflet = (mod as { default?: typeof import('leaflet') }).default ?? mod;
    }
    if (this.destroyed || this.map()) return;
    injectPinStyles();
    const map = this.leaflet.map(el);
    this.markerLayer = this.leaflet.layerGroup().addTo(map);
    map.on('click', (e: L.LeafletMouseEvent) => {
      if (this.draggable()) this.mapClick.emit({ lat: round6(e.latlng.lat), lng: round6(e.latlng.lng) });
    });
    map.on('moveend', () => {
      if (!this.view()) return;
      const center = map.getCenter();
      this.viewChange.emit({ lat: round6(center.lat), lng: round6(center.lng), zoom: map.getZoom() });
    });
    this.map.set(map);

    // A modal is still animating in when this runs, so the container may not have its final size yet.
    // Follow every size change: Leaflet must re-measure, and a fit computed for a smaller box (tiles
    // in one strip, pins outside the view) is redone for the real one.
    setTimeout(() => this.map()?.invalidateSize(), 350);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.onContainerResize(el));
      this.resizeObserver.observe(el);
    }
  }

  private onContainerResize(el: HTMLElement): void {
    const map = this.map();
    if (!map || this.destroyed) return;
    map.invalidateSize();
    const { clientWidth: width, clientHeight: height } = el;
    if (width === 0 || height === 0) return;
    const { width: fw, height: fh } = this.fittedSize;
    if (Math.abs(width - fw) > 20 || Math.abs(height - fh) > 20) {
      this.fittedKey = '';
      this.resized.update(n => n + 1);
    }
  }

  private renderMarkers(L: typeof import('leaflet'), map: L.Map, markers: MapMarker[], route: boolean, zoom: number, fallback: string): void {
    if (!this.markerLayer) return;
    this.markerLayer.clearLayers();

    const latLngs: L.LatLngExpression[] = [];
    for (const marker of markers) {
      const withImage = !!marker.imageUrl;
      const icon = L.divIcon({
        className: 'okr-pin-icon',
        html: pinHtml(marker, fallback, this.pinIconUrl()),
        // image pins: 24px icon + 36px thumbnail + label; the icon's bottom sits on the coordinate
        iconSize: withImage ? [140, 88] : [140, 52],
        iconAnchor: [70, 24], // pin tip (centre-x, ~bottom of the 24px marker) sits on the coordinate
      });
      const draggable = this.draggable();
      const leafletMarker = L.marker([marker.lat, marker.lng], draggable ? { icon, draggable: true } : { icon });
      leafletMarker.on('click', () => this.markerClick.emit(marker));
      if (draggable && markers.length === 1) {
        leafletMarker.on('dragend', () => {
          const at = leafletMarker.getLatLng();
          const moved = { lat: round6(at.lat), lng: round6(at.lng) };
          // the re-render that follows must not re-centre the map the user is looking at
          this.fittedKey = `${zoom}|${moved.lat},${moved.lng}`;
          this.pinMove.emit(moved);
        });
      }
      leafletMarker.addTo(this.markerLayer);
      // a thumbnail that fails to load (camera down) is removed instead of showing a broken-image glyph
      const thumb = leafletMarker.getElement()?.querySelector<HTMLImageElement>('.okr-pin-thumb');
      thumb?.addEventListener('error', () => thumb.remove(), { once: true });
      latLngs.push([marker.lat, marker.lng]);
    }

    const routeLatLngs = markers.filter(m => m.inRoute !== false).map((m): L.LatLngExpression => [m.lat, m.lng]);
    if (route && routeLatLngs.length > 1) {
      // the line sits in the overlay pane, below the marker pane: pins stay on top and clickable
      L.polyline(routeLatLngs, { className: 'okr-route-line', weight: 3, opacity: 0.8 }).addTo(this.markerLayer);
    }

    if (this.view()) return; // the caller's view, never a fit
    const key = `${zoom}|${markers.map(m => `${m.lat},${m.lng}`).join(';')}`;
    if (key === this.fittedKey) return;
    this.fittedKey = key;
    const size = map.getSize();
    this.fittedSize = { width: size.x, height: size.y };
    if (latLngs.length > 1) {
      map.fitBounds(L.latLngBounds(latLngs), { padding: FIT_PADDING, maxZoom: MAX_FIT_ZOOM });
    } else if (latLngs.length === 1) {
      map.setView(latLngs[0], zoom);
    } else {
      const view = this.emptyView();
      if (view) map.setView([view.lat, view.lng], view.zoom);
    }
  }
}

/**
 * Injects the marker styles globally. Leaflet renders divIcon HTML inside its own panes, outside the
 * component's view encapsulation, so the pin styles cannot live in the component `styles`.
 */
function injectPinStyles(): void {
  if (document.getElementById(PIN_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PIN_STYLE_ID;
  style.textContent = [
    '.okr-pin { display: flex; flex-direction: column; align-items: center; }',
    '.okr-pin-marker { position: relative; width: 22px; height: 22px; background: var(--ion-color-primary, #3880ff); border: 2.5px solid #fff; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); box-shadow: 0 2px 6px rgba(0,0,0,0.45); }',
    '.okr-pin-marker::after { content: ""; position: absolute; top: 50%; left: 50%; width: 8px; height: 8px; background: #fff; border-radius: 50%; transform: translate(-50%, -50%); }',
    '.okr-pin-label { margin-top: 5px; font-size: 12px; font-weight: 600; color: #222; white-space: nowrap; text-align: center; text-shadow: 0 0 3px #fff, 0 0 3px #fff, 0 0 3px #fff; }',
    '.okr-route-line { stroke: var(--ion-color-primary, #3880ff); }',
    '.okr-pin-image .okr-pin-icon { width: 24px; height: 24px; }',
    '.okr-pin-thumb { margin-top: 2px; width: 64px; height: 36px; object-fit: cover; border: 2px solid #fff; border-radius: 4px; box-shadow: 0 2px 6px rgba(0,0,0,0.45); background: #ddd; cursor: pointer; }',
  ].join('\n');
  document.head.appendChild(style);
}
