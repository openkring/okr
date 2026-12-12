import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, PLATFORM_ID, afterNextRender, computed, inject, input, signal, viewChild, ViewEncapsulation } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { IonButton } from '@ionic/angular';
import { catchError, firstValueFrom, of, timeout } from 'rxjs';
// type-only: the library itself is only ever reached through `import('maplibre-gl')` below (lazy-loading skill)
import type { Map as MapLibreMap, Marker, StyleSpecification } from 'maplibre-gl';

import { LocationService } from '@okr/location-data-access';
import { I18nService } from '@okr/shared-i18n';
import { HeroZoomConfig, IMAGE_CONFIG_SHAPE, IMAGE_STYLE_SHAPE, ImageConfig, ImageStyle } from '@okr/shared-models';
import { Img } from '@okr/shared-ui';
import { debugMessage, ZoomFlightPlan, zoomFlightPlan } from '@okr/shared-util-core';
import { SECTION_I18N_KEYS } from '@okr/cms-section-util';

/** the map gives up and leaves the poster when its first view is not painted within this time */
const MAP_DEADLINE_MS = 15000;
/** the live Location is given this long; then the snapshot of the config is used */
const LOCATION_TIMEOUT_MS = 3500;
const HOLD_ON_PIN_MS = 1400;

/**
 * MapLibre's stylesheet (80 kB) is a copied asset, not a global style or component style (the anyComponentStyle budget refuses it):
 * it is only requested here, with the map. EVERY APP that shows the zoom hero must ship it, as an assets glob in its project.json:
 * `{ "glob": "maplibre-gl.css", "input": "node_modules/maplibre-gl/dist", "output": "./assets/maplibre-gl" }`.
 * A stylesheet that cannot be loaded (asset missing, offline) rejects, and the hero keeps its poster rather than an unstyled map.
 */
function loadMapLibreStylesheet(): Promise<void> {
  if (document.querySelector('link[data-maplibre]')) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/assets/maplibre-gl/maplibre-gl.css';
    link.dataset['maplibre'] = '';
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(new Error('maplibre-gl.css could not be loaded'));
    };
    document.head.append(link);
  });
}

/** imagery without terrain: EOX Sentinel-2 cloudless (worldwide) below swisstopo SWISSIMAGE (CH), as the website's flyover */
const MAP_STYLE: StyleSpecification = {
  version: 8,
  projection: { type: 'globe' },
  sky: {
    'sky-color': '#5d8fc9',
    'horizon-color': '#cfe3f5',
    'fog-color': '#e8f0f8',
    'sky-horizon-blend': 0.6,
    'horizon-fog-blend': 0.6,
    'fog-ground-blend': 0.4,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 6, 1, 10, 0],
  },
  sources: {
    s2: {
      type: 'raster',
      tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg'],
      tileSize: 256,
      maxzoom: 14,
      attribution: '<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless 2016 by EOX</a> (Copernicus Sentinel data 2016)',
    },
    swissimage: {
      type: 'raster',
      tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg'],
      tileSize: 256,
      minzoom: 8,
      maxzoom: 19,
      bounds: [5.9, 45.8, 10.5, 47.85],
      attribution: '<a href="https://www.swisstopo.admin.ch" target="_blank" rel="noopener">© swisstopo</a>',
    },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0b1a2b' } },
    { id: 's2', type: 'raster', source: 's2' },
    { id: 'swissimage', type: 'raster', source: 'swissimage', minzoom: 10, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0, 12, 1] } },
  ],
};

/**
 * The zoom hero's background (spec 1.216): the globe, a flight down to a location and its pin, on a MapLibre map with satellite imagery.
 * The hero's cover image is the poster until the first view is painted, and stays when the map cannot be drawn (tiles, CSP, WebGL).
 * Loaded on demand by `loadHeroZoomMap` in the hero section; MapLibre comes in with this chunk only and its stylesheet is requested with the map.
 */
@Component({
  selector: 'okr-hero-zoom-map',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // None: MapLibre builds its DOM itself (the pin, the controls)
  encapsulation: ViewEncapsulation.None,
  imports: [Img, IonButton],
  styleUrl: './hero-zoom-map.css',
  template: `
    <okr-img class="zoom-poster" [image]="posterImage()" [imageStyle]="posterStyle()" />
    <div #mapHost class="zoom-map" [class.is-ready]="state() === 'ready'"></div>
    @if (state() === 'ready') {
      <ion-button class="zoom-replay" size="small" (click)="replay()">{{ i18n.replay() }}</ion-button>
    }
  `,
})
export class HeroZoomMap {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly locationService = inject(LocationService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly mapHost = viewChild.required<ElementRef<HTMLElement>>('mapHost');

  protected readonly i18n = inject(I18nService).translateAll({ replay: SECTION_I18N_KEYS.hero_zoom_replay });

  /** the location to fly to: its key (live lookup) and the snapshot used when the lookup fails */
  public readonly zoom = input.required<HeroZoomConfig>();
  /** the hero's cover image: shown until the map is painted and whenever the map cannot be drawn */
  public readonly poster = input<ImageConfig | undefined>();
  public readonly posterImageStyle = input<ImageStyle | undefined>();

  /** idle: not started; loading; ready: the map is painted; failed: the poster stays */
  protected readonly state = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  protected readonly posterImage = computed(() => this.poster() ?? IMAGE_CONFIG_SHAPE);
  protected readonly posterStyle = computed(() => this.posterImageStyle() ?? IMAGE_STYLE_SHAPE);

  private map: MapLibreMap | undefined;
  private marker: Marker | undefined;
  private pinEl: HTMLElement | undefined;
  private plan: ZoomFlightPlan | undefined;
  private observer: IntersectionObserver | undefined;
  private flightId = 0;
  private orbiting = false;
  private userTookOver = false;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private started = false;

  constructor() {
    afterNextRender(() => this.observe());
    inject(DestroyRef).onDestroy(() => this.destroy());
  }

  /** the flight starts when the hero first scrolls into view, not at page load */
  private observe(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (typeof IntersectionObserver === 'undefined') {
      void this.start();
      return;
    }
    this.observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        this.observer?.disconnect();
        void this.start();
      }
    });
    this.observer.observe(this.host.nativeElement);
  }

  private async start(): Promise<void> {
    if (this.started || this.destroyed) return;
    this.started = true;
    this.state.set('loading');
    try {
      const [maplibre, target] = await Promise.all([import('maplibre-gl'), this.resolveTarget(), loadMapLibreStylesheet()]);
      if (this.destroyed) return;
      this.plan = zoomFlightPlan({ ...this.zoom(), latitude: target.latitude, longitude: target.longitude });
      this.createMap(maplibre, target);
    } catch (error) {
      this.fail(error);
    }
  }

  /** the live Location wins (name = pin label); the snapshot of the config covers a missing or unreadable one */
  private async resolveTarget(): Promise<{ latitude: number; longitude: number; label: string }> {
    const config = this.zoom();
    const snapshot = { latitude: config.latitude, longitude: config.longitude, label: config.label };
    if (!config.locationKey) return snapshot;
    // a read that hangs (offline, no cache) must not hold the poster: after LOCATION_TIMEOUT_MS the snapshot is used
    const location = await firstValueFrom(
      this.locationService.read(config.locationKey).pipe(timeout({ first: LOCATION_TIMEOUT_MS }), catchError(() => of(undefined))),
      { defaultValue: undefined },
    );
    if (!location || location.isArchived || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude) || (location.latitude === 0 && location.longitude === 0)) return snapshot;
    return { latitude: location.latitude, longitude: location.longitude, label: location.name || snapshot.label };
  }

  private createMap(maplibre: typeof import('maplibre-gl'), target: { latitude: number; longitude: number; label: string }): void {
    const plan = this.plan as ZoomFlightPlan;
    const map = new maplibre.Map({
      container: this.mapHost().nativeElement,
      style: MAP_STYLE,
      center: plan.start.center,
      zoom: plan.start.zoom,
      pitch: plan.start.pitch,
      bearing: plan.start.bearing,
      maxPitch: 80,
      attributionControl: { compact: true },
    });
    this.map = map;
    map.addControl(new maplibre.NavigationControl({ visualizePitch: true }), 'bottom-right');

    const pin = document.createElement('div');
    pin.className = 'zoom-pin';
    const dot = document.createElement('span');
    dot.className = 'zoom-pin-dot';
    const label = document.createElement('span');
    label.className = 'zoom-pin-label';
    label.textContent = target.label;
    pin.append(dot, label);
    this.pinEl = pin;
    this.marker = new maplibre.Marker({ element: pin, anchor: 'bottom' }).setLngLat([target.longitude, target.latitude]);

    const takeOver = () => {
      this.userTookOver = true;
      this.orbiting = false;
    };
    ['mousedown', 'touchstart', 'wheel', 'keydown'].forEach((evt) => map.getCanvasContainer().addEventListener(evt, takeOver, { passive: true }));

    // an error before the first painted view (tiles blocked, CSP, no WebGL) keeps the poster; later single tile errors are ignored
    map.on('error', (event) => {
      if (this.state() === 'loading') this.fail(event.error);
    });
    this.deadline = setTimeout(() => {
      if (this.state() === 'loading') this.fail(new Error('map not idle in time'));
    }, MAP_DEADLINE_MS);
    map.once('load', () =>
      map.once('idle', () => {
        clearTimeout(this.deadline);
        if (this.destroyed || this.state() !== 'loading') return;
        this.state.set('ready');
        void this.fly();
      }),
    );
  }

  private fail(error: unknown): void {
    debugMessage(`HeroZoomMap: map not available, poster stays (${error instanceof Error ? error.message : String(error)})`);
    this.flightId++;
    this.state.set('failed');
    this.removeMap();
  }

  private removeMap(): void {
    clearTimeout(this.deadline);
    this.orbiting = false;
    this.marker?.remove();
    this.marker = undefined;
    this.map?.remove();
    this.map = undefined;
  }

  protected replay(): void {
    void this.fly(true);
  }

  /** globe -> overview (long arc) -> settle on the location, then the pin and a slow orbit; no motion for «reduce motion» */
  private async fly(fromStart = false): Promise<void> {
    const map = this.map;
    const plan = this.plan;
    if (!map || !plan) return;
    const id = ++this.flightId;
    this.userTookOver = false;
    this.orbiting = false;
    this.hidePin();
    if (fromStart) map.jumpTo(plan.start);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      map.jumpTo(plan.final);
      this.showPin();
      return;
    }
    const arrived = await new Promise<boolean>((resolve) => {
      const { speed, curve, ...overview } = plan.overview;
      map.flyTo({ ...overview, speed, curve, essential: true });
      map.once('moveend', () => {
        if (id !== this.flightId || this.userTookOver) return resolve(false);
        const { durationMs, ...final } = plan.final;
        map.easeTo({ ...final, duration: durationMs, easing: (t) => 1 - Math.pow(1 - t, 3), essential: true });
        map.once('moveend', () => resolve(id === this.flightId && !this.userTookOver));
      });
    });
    if (!arrived || this.destroyed) return;
    this.showPin();
    await new Promise((resolve) => setTimeout(resolve, HOLD_ON_PIN_MS));
    if (id === this.flightId && !this.userTookOver && !this.destroyed) this.startOrbit();
  }

  private showPin(): void {
    if (!this.map || !this.marker || !this.pinEl) return;
    this.marker.addTo(this.map);
    const pin = this.pinEl;
    requestAnimationFrame(() => pin.classList.add('is-visible'));
  }

  private hidePin(): void {
    this.pinEl?.classList.remove('is-visible');
    this.marker?.remove();
  }

  private startOrbit(): void {
    if (this.orbiting || !this.plan) return;
    this.orbiting = true;
    const step = () => {
      if (!this.orbiting || !this.map || !this.plan) return;
      this.map.setBearing((this.map.getBearing() + this.plan.orbitDegPerFrame) % 360);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  private destroy(): void {
    this.destroyed = true;
    this.flightId++;
    this.observer?.disconnect();
    this.removeMap();
  }
}
