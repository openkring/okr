import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, untracked, ViewEncapsulation } from '@angular/core';
import { ActionSheetController, IonButton, IonIcon, ModalController } from '@ionic/angular';
import type * as MapLibre from 'maplibre-gl';

import { SvgIconPipe } from '@okr/shared-pipes';
import { dismissOverlay } from '@okr/shared-util-angular';
import { getSvgIconUrl } from '@okr/shared-util-core';
import {
  CLOSING_MS, FlyLeg, FlyStop, FlyTimeline, JournalI18n, JournalTileSource, iconImageSrc, legIconsOf, OPENING_MS, transportIconOf, transportLabelsOf,
} from '@okr/travel-journal-util';

import { addMapLibreStylesheet, loadMapLibre, rasterStyle, replaceRasterLayers } from './journal-maplibre';

/**
 * The flyover (spec 1.113 phase 2, design 2026-10-24): a globe flight over the journal's route, opened as a
 * full-screen modal. It zooms in from space to the first footprint, moves a marker with the transport of each
 * stretch along the route and pops up a round thumbnail at every footprint; at the end it zooms out to the whole
 * route and closes. MapLibre is imported here, lazily, so no start bundle carries it; its worker and stylesheet
 * are app assets under `assets/maplibre/` (also offline on the iPad).
 */
/** A base layer the flyover offers: raster tiles only. */
export interface FlyoverLayer { id: string; label: string; sources: JournalTileSource[] }
/** A tappable point above the map (embedded, e.g. an iceberg, spec 2.122): a diamond with its label. */
export interface FlyoverMarker { key: string; lat: number; lng: number; label: string }

/** The trip plan on an embedded flyover (1.234), positions as [lng, lat]. */
export interface FlyoverPlan {
  behind: [number, number][];
  ahead: [number, number][];
  stops: { key: string; lat: number; lng: number; label: string; skipped: boolean }[];
}

/**
 * What the embedded flyover shows once the flight is over (guest page): the current position (`banner`, the map as a top
 * row) or the whole trip (`full`, `play`). The page passes a new mode after it resized the map.
 */
export type FlyoverMode = 'play' | 'banner' | 'full';

const HANDLERS = ['dragPan', 'scrollZoom', 'boxZoom', 'dragRotate', 'keyboard', 'doubleClickZoom', 'touchZoomRotate', 'touchPitch'] as const;
const BANNER_ZOOM = 5;

/** Cumulative distances along a path (plain degrees — enough to move a marker evenly). */
function cumulative(path: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < path.length; i++) out.push(out[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  return out;
}

function pointAt(path: [number, number][], dist: number[], f: number): [number, number] {
  const total = dist[dist.length - 1];
  if (total === 0) return path[path.length - 1];
  const target = f * total;
  let i = 1;
  while (i < dist.length - 1 && dist[i] < target) i++;
  const span = dist[i] - dist[i - 1] || 1;
  const t = (target - dist[i - 1]) / span;
  return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t];
}

/** A zoom that shows a leg whole: longer legs fly higher. */
function legZoom(path: [number, number][]): number {
  const lngs = path.map((p) => p[0]);
  const lats = path.map((p) => p[1]);
  const span = Math.max(Math.max(...lngs) - Math.min(...lngs), Math.max(...lats) - Math.min(...lats), 0.05);
  return Math.max(1.5, Math.min(9, Math.log2(360 / span) - 0.5));
}

@Component({
  selector: 'okr-journal-flyover',
  standalone: true,
  imports: [IonButton, IonIcon, SvgIconPipe],
  encapsulation: ViewEncapsulation.None, // markers are created by MapLibre outside the component view
  styles: [`
    okr-journal-flyover { display: block; position: relative; width: 100%; height: 100%; background: #0b1d33; }
    okr-journal-flyover .okr-flyover-map { position: absolute; inset: 0; }
    okr-journal-flyover .okr-flyover-bar { position: absolute; left: 0; right: 0; bottom: 0; display: flex; justify-content: center; gap: 8px;
      padding: 12px; padding-bottom: calc(12px + env(safe-area-inset-bottom)); background: linear-gradient(transparent, rgba(0,0,0,.45)); }
    okr-journal-flyover .okr-flyover-title { position: absolute; top: calc(12px + env(safe-area-inset-top)); left: 16px; right: 16px;
      color: #fff; font-size: 1.1rem; text-shadow: 0 1px 4px rgba(0,0,0,.7); text-align: center; pointer-events: none; }
    .okr-flyover-marker { width: 34px; height: 34px; border-radius: 50%; background: #fff; border: 2px solid #ff7a3d; box-sizing: border-box;
      display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 4px rgba(0,0,0,.55); pointer-events: none; }
    .okr-flyover-marker img { width: 20px; height: 20px; display: block; }
    .okr-flyover-marker.dot { width: 16px; height: 16px; background: #ff7a3d; border-color: #fff; }
    .okr-flyover-pin { width: 52px; height: 52px; border-radius: 50%; border: 3px solid #fff; overflow: hidden; background: #8aa;
      box-shadow: 0 2px 6px rgba(0,0,0,.5); transform: scale(0); transition: transform .35s cubic-bezier(.2,1.6,.4,1); }
    .okr-flyover-pin.shown { transform: scale(1); }
    .okr-flyover-pin img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .okr-flyover-leg { width: 26px; height: 26px; border-radius: 50%; background: #fff; border: 2px solid #ff7a3d; box-sizing: border-box;
      display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px rgba(0,0,0,.5); pointer-events: none; }
    .okr-flyover-leg img { width: 15px; height: 15px; display: block; }
    .okr-flyover-leg.planned { border: 2px dashed #555; opacity: 0.85; }
    .okr-flyover-pin.clickable { cursor: pointer; }
    .okr-flyover-pin.clickable:focus-visible { outline: 3px solid #ff7a3d; outline-offset: 2px; }
    .okr-flyover-plan-stop { width: 14px; height: 14px; border-radius: 50%; border: 2px solid #fff; background: rgba(11,29,51,.55);
      box-shadow: 0 1px 3px rgba(0,0,0,.6); cursor: pointer; }
    .okr-flyover-plan-stop.skipped { opacity: .45; }
    /* the page's overlay markers (icebergs): own class, the moving marker's .okr-flyover-marker takes no taps */
    .okr-flyover-overlay { display: flex; align-items: center; gap: 4px; cursor: pointer; }
    .okr-flyover-overlay::before { content: ''; width: 10px; height: 10px; transform: rotate(45deg); border: 2px solid #1d4e89;
      background: #fff; box-shadow: 0 0 3px rgba(0,0,0,.6); }
    .okr-flyover-overlay span { font-size: 11px; font-weight: 600; color: #fff; text-shadow: 0 0 3px #1d4e89, 0 0 2px #000; }
    .okr-flyover-overlay:focus-visible { outline: 3px solid #ff7a3d; outline-offset: 2px; }
    .okr-flyover-plan-stop:focus-visible { outline: 3px solid #ff7a3d; outline-offset: 2px; }
    okr-journal-flyover .okr-flyover-layer { position: absolute; top: 10px; right: 10px; width: 40px; height: 40px; border-radius: 50%;
      border: 0; background: rgba(255,255,255,.92); color: #10253d; display: grid; place-items: center; box-shadow: 0 1px 4px rgba(0,0,0,.35);
      cursor: pointer; font-size: 22px; }
  `],
  template: `
    <div class="okr-flyover-map"></div>
    <div class="okr-flyover-title">{{ caption() }}</div>
    @if (embedded()) {
      <button type="button" class="okr-flyover-layer" [attr.aria-label]="i18n().layer_switch()" (click)="layerRequested.emit()">
        <ion-icon src="{{ 'map' | svgIcon }}" aria-hidden="true" />
      </button>
    } @else {
      <div class="okr-flyover-bar">
        <ion-button size="small" (click)="togglePause()">{{ paused() ? i18n().flyover_resume() : i18n().flyover_pause() }}</ion-button>
        @if (layers().length > 1) {
          <ion-button size="small" fill="outline" color="light" [attr.aria-label]="i18n().layer_switch()" (click)="chooseLayer()">{{ layer()?.label }}</ion-button>
        }
        <ion-button size="small" fill="outline" color="light" (click)="close()">{{ i18n().flyover_skip() }}</ion-button>
      </div>
    }
  `,
})
export class JournalFlyover {
  private readonly modalController = inject(ModalController);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly el = inject(ElementRef<HTMLElement>);

  public readonly timeline = input.required<FlyTimeline>();
  /** The base layers to choose from, the first is shown at the start (flyoverLayers); a switch lasts for this flight. */
  public readonly layers = input<FlyoverLayer[]>([]);
  public readonly i18n = input.required<JournalI18n>();
  /**
   * Inside a page (the guest page, 1.234) instead of a modal: no bar and no closing at the end — the flight ends on
   * the whole route and plan, the thumbnails stay as clickable markers, and the page sets the size through `mode`.
   */
  public readonly embedded = input(false);
  /** Embedded: false shows the whole trip at once (the guest has seen the flight, e.g. back from a footprint). */
  public readonly autoplay = input(true);
  public readonly mode = input<FlyoverMode>('play');
  public readonly plan = input<FlyoverPlan>();
  /** The banner's centre ([lng, lat]): the current position. */
  public readonly focus = input<[number, number] | undefined>();
  /** Embedded: the base layer the page chose (its layer panel); the first layer without one. */
  public readonly layerId = input<string | undefined>();

  /** A footprint thumbnail was tapped (its key); embedded only. */
  public readonly stopClicked = output<string>();
  /** Embedded: tappable points above the route (e.g. icebergs), drawn once the map is loaded and redrawn on change. */
  public readonly markers = input<FlyoverMarker[]>([]);
  /** A marker was tapped (its key); embedded only. */
  public readonly markerClicked = output<string>();
  /** A stop of the plan was tapped (its key); embedded only. */
  public readonly planStopClicked = output<string>();
  /** The layer button was tapped; the page shows its layer panel. */
  public readonly layerRequested = output<void>();
  /** Embedded: the flight is over (played out, interrupted or skipped for reduced motion); fires once. */
  public readonly flightEnded = output<void>();

  protected readonly paused = signal(false);
  protected readonly caption = signal('');

  private readonly chosenId = signal<string | undefined>(undefined);
  protected readonly layer = computed(() => this.layers().find((l) => l.id === (this.chosenId() ?? this.layerId())) ?? this.layers()[0]);
  private layerSheet?: HTMLIonActionSheetElement;
  private shownId = '';
  private styleLoaded = false;

  private map?: MapLibre.Map;
  private lib?: typeof MapLibre;
  private frame?: number;
  private destroyed = false;
  private pausedAt = 0;
  private pausedTotal = 0;
  private interrupted = false;
  private finished = false;
  private readonly pinned = new Set<string>();
  private flyMarker?: MapLibre.Marker;
  private overlayMarkers: MapLibre.Marker[] = [];

  public constructor() {
    afterNextRender(() => void this.start());
    // the page's layer choice (embedded): drawn as soon as the style is loaded
    effect(() => {
      this.layer();
      untracked(() => this.showLayer());
    });
    // the page's markers (embedded): as soon as the style is loaded, then on every change
    effect(() => {
      this.markers();
      untracked(() => this.showMarkers());
    });
    // the page resized the map (after its height transition): fit it to the new size
    effect(() => {
      const mode = this.mode();
      this.focus();
      untracked(() => this.applyMode(mode));
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      if (this.frame !== undefined) cancelAnimationFrame(this.frame);
      void this.layerSheet?.dismiss(); // the flight ended under the open layer choice
      this.map?.remove();
      this.map = undefined;
    });
  }

  protected togglePause(): void {
    if (this.paused()) {
      this.pausedTotal += performance.now() - this.pausedAt;
      this.paused.set(false);
    } else {
      this.pausedAt = performance.now();
      this.paused.set(true);
    }
  }

  /** The choice of base layers; the flight goes on underneath. */
  protected async chooseLayer(): Promise<void> {
    const sheet = await this.actionSheetController.create({
      header: this.i18n().layer_switch(),
      buttons: [
        ...this.layers().map((l) => ({ text: l.label, data: l.id, role: l.id === this.layer()?.id ? 'selected' : undefined })),
        { text: this.i18n().cancel(), role: 'cancel' },
      ],
    });
    if (this.destroyed) return; // the flight ended meanwhile
    this.layerSheet = sheet;
    await sheet.present();
    const { data, role } = await sheet.onDidDismiss<string>();
    this.layerSheet = undefined;
    if (this.destroyed || role === 'cancel' || role === 'backdrop' || !data) return;
    this.chosenId.set(data);
    this.showLayer();
  }

  /** Draws the chosen layer below the route; before the style is loaded the switch waits for it. */
  private showLayer(): void {
    const layer = this.layer();
    if (!this.map || !this.styleLoaded || !layer || layer.id === this.shownId) return;
    this.shownId = layer.id;
    // below the lowest drawn line: the plan when there is one, else the route
    replaceRasterLayers(this.map, layer.sources, this.map.getLayer('plan-behind') ? 'plan-behind' : this.map.getLayer('plan-ahead') ? 'plan-ahead' : 'route');
  }

  protected async close(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'close');
  }

  /**
   * Stops the flight where it is (a thumbnail tapped, the page scrolled): the whole route is drawn, every thumbnail
   * shown and the map shows the whole trip with its plan. Does nothing once the flight is over.
   */
  public interrupt(): void {
    if (this.interrupted || this.finished) return;
    this.interrupted = true;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    if (this.map && this.lib && this.styleLoaded) this.finish(this.map, this.lib, 0);
  }

  /** Embedded: the page changed the map's size (a new layout); the map takes it and shows the trip or position again. */
  public resize(): void {
    this.applyMode(this.mode());
  }

  private get stopped(): boolean {
    return this.destroyed || this.interrupted;
  }

  /**
   * Embedded: the map takes its new size and, once the flight is over, shows the current position (`banner`) or the whole
   * trip. The guest moves and zooms the map only then: during the flight the flight keeps the camera.
   */
  private applyMode(mode: FlyoverMode): void {
    const map = this.map;
    if (!this.embedded() || !map || !this.styleLoaded) return;
    map.resize();
    this.gestures(map, this.finished);
    if (!this.finished) return; // the flight is still on: it keeps the camera
    const focus = this.focus();
    if (mode === 'banner' && focus) map.jumpTo({ center: focus, zoom: Math.min(map.getZoom(), BANNER_ZOOM) });
    else this.fitAll(map, this.lib, 0);
  }

  private gestures(map: MapLibre.Map, on: boolean): void {
    for (const h of HANDLERS) {
      if (on) map[h].enable();
      else map[h].disable();
    }
  }

  /** The whole route and plan in view. */
  private fitAll(map: MapLibre.Map, lib: typeof MapLibre | undefined, duration: number): void {
    if (!lib) return;
    const timeline = this.timeline();
    const bounds = new lib.LngLatBounds();
    for (const s of [timeline.start, ...timeline.legs.map((l) => l.to)]) bounds.extend([s.lng, s.lat]);
    for (const p of [...(this.plan()?.behind ?? []), ...(this.plan()?.ahead ?? [])]) bounds.extend(p);
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 40, duration, maxZoom: 8 });
  }

  /** The end of an embedded flight: whole route, all thumbnails, the trip in view; `flightEnded` fires once. */
  private finish(map: MapLibre.Map, lib: typeof MapLibre, duration: number): void {
    if (this.finished || this.destroyed) return;
    this.finished = true;
    this.caption.set('');
    if (this.embedded()) this.gestures(map, true);
    this.flyMarker?.remove();
    const timeline = this.timeline();
    const real = timeline.legs.filter((l) => !l.planned);
    const line: [number, number][] = [[timeline.start.lng, timeline.start.lat], ...real.flatMap((l) => l.path)];
    (map.getSource('route') as MapLibre.GeoJSONSource | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } });
    this.legIcons(map, lib, timeline);
    for (const s of [...(timeline.startPlanned ? [] : [timeline.start]), ...real.map((l) => l.to)]) this.pin(map, lib, s);
    if (this.mode() === 'banner' && this.focus()) map.jumpTo({ center: this.focus() as [number, number], zoom: BANNER_ZOOM });
    else this.fitAll(map, lib, duration);
    this.flightEnded.emit();
  }

  private async start(): Promise<void> {
    addMapLibreStylesheet();
    const lib = await loadMapLibre();
    if (this.destroyed) return;
    this.lib = lib;
    const container = (this.el.nativeElement as HTMLElement).querySelector('.okr-flyover-map') as HTMLElement;
    const timeline = this.timeline();
    this.shownId = this.layer()?.id ?? '';
    // embedded: interactive, with every gesture off until the flight is over
    const map = new lib.Map({
      container, attributionControl: false, interactive: this.embedded(),
      center: [timeline.start.lng, timeline.start.lat], zoom: 0.8,
      style: rasterStyle(this.layer()?.sources ?? [], '#163a5f', 'globe'),
    });
    this.map = map;
    // the sources' credit (i) at the top left: at the bottom right it covers the page's expand button
    map.addControl(new lib.AttributionControl({ compact: true }), this.embedded() ? 'top-left' : 'bottom-right');
    if (this.embedded()) this.gestures(map, false);
    map.on('load', () => {
      this.addPlan(map, lib);
      const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      const flight = this.embedded() && (reduced || this.interrupted || !this.autoplay()) ? undefined : this.fly(map, lib, timeline); // adds the route first
      if (!flight) this.addRoute(map);
      this.styleLoaded = true;
      this.showLayer();
      this.showMarkers();
      if (!flight) this.finish(map, lib, 0);
      else this.applyMode(this.mode());
      void flight;
    });
  }

  /** The route line (filled while flying). */
  private addRoute(map: MapLibre.Map): void {
    if (map.getSource('route')) return;
    map.addSource('route', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } } });
    map.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': '#ff7a3d', 'line-width': 3, 'line-dasharray': [2, 1.5] } });
  }

  /**
   * The plan (embedded, 1.234): a faint dashed line under the route, the stops not yet reached dashed, and a small
   * ring per planned stop. White, not grey: the flyover's imagery is dark.
   */
  private addPlan(map: MapLibre.Map, lib: typeof MapLibre): void {
    const plan = this.plan();
    if (!this.embedded() || !plan) return;
    const line = (id: string, coordinates: [number, number][], opacity: number, dash: number[]) => {
      if (coordinates.length < 2) return;
      map.addSource(id, { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } } });
      map.addLayer({ id, type: 'line', source: id, paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-opacity': opacity, 'line-dasharray': dash } });
    };
    line('plan-behind', plan.behind, 0.4, [1, 2]);
    line('plan-ahead', plan.ahead, 0.85, [2, 2]);
    for (const stop of plan.stops) {
      const el = document.createElement('div');
      el.className = stop.skipped ? 'okr-flyover-plan-stop skipped' : 'okr-flyover-plan-stop';
      this.clickable(el, stop.label, () => this.planStopClicked.emit(stop.key));
      new lib.Marker({ element: el }).setLngLat([stop.lng, stop.lat]).addTo(map);
    }
  }

  /** The page's markers, replacing the ones drawn before. */
  private showMarkers(): void {
    const map = this.map;
    const lib = this.lib;
    if (!map || !lib || !this.styleLoaded || !this.embedded()) return;
    for (const m of this.overlayMarkers) m.remove();
    this.overlayMarkers = this.markers().map((m) => {
      const el = document.createElement('div');
      el.className = 'okr-flyover-overlay';
      const label = document.createElement('span');
      label.textContent = m.label;
      el.appendChild(label);
      this.clickable(el, m.label, () => {
        this.interrupt();
        this.markerClicked.emit(m.key);
      });
      // anchored at the diamond, the label to its right
      return new lib.Marker({ element: el, anchor: 'left', offset: [-7, 0] }).setLngLat([m.lng, m.lat]).addTo(map);
    });
  }

  /** A marker the guest can tap or reach with the keyboard. */
  private clickable(el: HTMLElement, label: string, action: () => void): void {
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', label);
    el.title = label;
    el.addEventListener('click', (e) => { e.stopPropagation(); action(); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); action(); }
    });
  }

  private async fly(map: MapLibre.Map, lib: typeof MapLibre, timeline: FlyTimeline): Promise<void> {
    this.addRoute(map);
    const marker = document.createElement('div');
    this.markerIcon(marker, undefined);
    const markerRef = new lib.Marker({ element: marker }).setLngLat([timeline.start.lng, timeline.start.lat]).addTo(map);
    this.flyMarker = markerRef;

    // a plan-only flight starts at plan stop 1, which has no thumbnail
    this.caption.set(timeline.start.title);
    if (!timeline.startPlanned) this.pin(map, lib, timeline.start);
    map.flyTo({ center: [timeline.start.lng, timeline.start.lat], zoom: timeline.legs[0] ? legZoom(timeline.legs[0].path) : 6, duration: OPENING_MS, essential: true });
    await this.wait(OPENING_MS);

    const drawn: [number, number][] = [[timeline.start.lng, timeline.start.lat]];
    for (const leg of timeline.legs) {
      if (this.stopped) return;
      this.markerIcon(marker, leg.transport);
      this.caption.set(leg.to.title);
      // a planned leg moves the marker only: the dashed plan already shows the way
      await this.runLeg(map, markerRef, leg, leg.planned ? undefined : drawn);
      if (!leg.planned) this.pin(map, lib, leg.to);
    }
    if (this.stopped) return;
    if (this.embedded()) return this.finish(map, lib, CLOSING_MS);
    const all = [timeline.start, ...timeline.legs.map((l) => l.to)];
    const bounds = new lib.LngLatBounds();
    for (const s of all) bounds.extend([s.lng, s.lat]);
    map.fitBounds(bounds, { padding: 60, duration: CLOSING_MS, maxZoom: 8 });
    await this.wait(CLOSING_MS + 1500);
    if (!this.destroyed) await this.close();
  }

  /** Moves the marker along one leg in its share of the time; the route line grows behind it. */
  private runLeg(map: MapLibre.Map, marker: MapLibre.Marker, leg: FlyLeg, drawn: [number, number][] | undefined): Promise<void> {
    const dist = cumulative(leg.path);
    const zoom = legZoom(leg.path);
    const startDrawn = drawn?.length ?? 0;
    return new Promise((resolve) => {
      const started = performance.now();
      const pausedBefore = this.pausedTotal;
      const tick = (now: number) => {
        if (this.stopped) return resolve();
        if (this.paused()) {
          this.frame = requestAnimationFrame(tick);
          return;
        }
        const f = Math.min(1, (now - started - (this.pausedTotal - pausedBefore)) / leg.durationMs);
        const p = pointAt(leg.path, dist, f);
        marker.setLngLat(p);
        if (drawn) {
          drawn.length = startDrawn;
          const reached = leg.path.filter((_, i) => dist[i] <= f * dist[dist.length - 1]);
          drawn.push(...reached, p);
          (map.getSource('route') as MapLibre.GeoJSONSource | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: drawn } });
        }
        map.jumpTo({ center: p, zoom: map.getZoom() + (zoom - map.getZoom()) * 0.08 });
        if (f < 1) {
          this.frame = requestAnimationFrame(tick);
        } else {
          if (drawn) {
            drawn.length = startDrawn;
            drawn.push(...leg.path);
          }
          resolve();
        }
      };
      this.frame = requestAnimationFrame(tick);
    });
  }

  /**
   * The moving marker: the transport icon of the stretch from the icon collection (bundled on the journal pages, so a
   * data URL without a request), as the legs draw it; a plain dot without a transport or icon.
   */
  private markerIcon(marker: HTMLElement, transport: FlyLeg['transport']): void {
    const icon = transportIconOf(transport);
    marker.replaceChildren();
    marker.className = icon ? 'okr-flyover-marker' : 'okr-flyover-marker dot';
    if (!icon || !transport) return;
    const img = document.createElement('img');
    img.src = iconImageSrc(getSvgIconUrl('', icon));
    img.alt = transportLabelsOf(this.i18n())[transport];
    marker.appendChild(img);
  }

  /** «Unterwegs mit»: an icon halfway along each leg, the planned ones faded; under the thumbnails. */
  private legIcons(map: MapLibre.Map, lib: typeof MapLibre, timeline: FlyTimeline): void {
    const labels = transportLabelsOf(this.i18n());
    for (const leg of legIconsOf(timeline)) {
      const el = document.createElement('div');
      el.className = leg.planned ? 'okr-flyover-leg planned' : 'okr-flyover-leg';
      const img = document.createElement('img');
      // the journal pages bundle the transport icons (JOURNAL_ICONS): a data URL, no request, works offline
      img.src = iconImageSrc(getSvgIconUrl('', leg.icon));
      img.alt = labels[leg.transport];
      el.title = labels[leg.transport];
      el.appendChild(img);
      new lib.Marker({ element: el }).setLngLat([leg.lng, leg.lat]).addTo(map);
    }
  }

  /** The footprint's round thumbnail pops up and stays. */
  private pin(map: MapLibre.Map, lib: typeof MapLibre, stop: FlyStop): void {
    if (this.pinned.has(stop.key)) return;
    this.pinned.add(stop.key);
    const el = document.createElement('div');
    el.className = 'okr-flyover-pin';
    if (this.embedded()) {
      el.classList.add('clickable');
      // a tap stops the flight and opens the footprint
      this.clickable(el, stop.title, () => {
        this.interrupt();
        this.stopClicked.emit(stop.key);
      });
    }
    if (stop.thumb) {
      const img = document.createElement('img');
      img.src = stop.thumb;
      img.alt = stop.title;
      el.appendChild(img);
    }
    new lib.Marker({ element: el }).setLngLat([stop.lng, stop.lat]).addTo(map);
    requestAnimationFrame(() => el.classList.add('shown'));
  }

  /** Waits `ms` of flyover time (pauses do not count). */
  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      let left = ms;
      let last = performance.now();
      const tick = (now: number) => {
        if (this.stopped) return resolve();
        if (!this.paused()) left -= now - last;
        last = now;
        if (left <= 0) resolve();
        else this.frame = requestAnimationFrame(tick);
      };
      this.frame = requestAnimationFrame(tick);
    });
  }
}
