import { Component, DestroyRef, ElementRef, PLATFORM_ID, afterNextRender, computed, effect, inject, input, untracked, viewChild } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { IonNote } from '@ionic/angular';
import type * as L from 'leaflet';

import { loadLeaflet } from '@okr/shared-ui';
import { AIR_TRAFFIC_RADIUS_M, type Aircraft } from '@okr/mobility-flighttracker-util';

import { FlightTrackerStore } from './flighttracker.store';

const SWITZERLAND: L.LatLngTuple = [46.8, 8.2];
const START_ZOOM = 8;
/** as long as the server keeps an answer: asking more often would bring the same positions */
const REFRESH_MS = 120_000;
/** a dragged map asks once it has come to rest */
const MOVE_DEBOUNCE_MS = 700;

const LINK = 'target="_blank" rel="noopener"';
const MAP_ATTRIBUTION = `© <a href="https://www.openstreetmap.org/copyright" ${LINK}>OpenStreetMap</a>`;
/** Agreed with adsb.lol (ODbL): always visible on the map, with both links. Never translate, shorten or hide it. */
const DATA_ATTRIBUTION =
  `Aircraft data: <a href="https://www.adsb.lol" ${LINK}>adsb.lol</a>, <a href="https://opendatacommons.org/licenses/odbl/1-0/" ${LINK}>ODbL 1.0</a>`;

/** The plane symbol, turned to its course. `track` is a number, so nothing from the data source reaches the markup as text. */
function planeSvg(aircraft: Aircraft): string {
  const fill = aircraft.onGround ? '#757575' : '#1565c0';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" style="display:block;transform:rotate(${Number(aircraft.track) || 0}deg)">`
    + `<path fill="${fill}" stroke="#fff" stroke-width="0.8" d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/></svg>`;
}

/**
 * The first segment of the flight tracker page: all aircraft around the centre of the map (adsb.lol, through our own callable
 * `getAirTraffic`), within the circle drawn on the map. New positions every two minutes, only while the page is in front.
 * Leaflet is imported when the map opens.
 */
@Component({
  selector: 'okr-flighttracker-traffic',
  standalone: true,
  imports: [IonNote],
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; }
    /* its own stacking context keeps Leaflet's controls below menus and modals */
    .map { flex: 1; min-height: 0; isolation: isolate; }
    ion-note { flex: none; padding: 6px 16px; font-size: 0.85rem; }
    :host ::ng-deep .okr-aircraft { background: none; border: none; }
  `],
  template: `
    <div #map class="map"></div>
    @if (message(); as msg) {
      <ion-note color="danger" role="status">{{ msg }}</ion-note>
    } @else if (updatedAt()) {
      <ion-note role="status">{{ store.i18n.trafficUpdated() }} {{ updatedAt() }}</ion-note>
    }
  `
})
export class FlightTrackerTraffic {
  protected readonly store = inject(FlightTrackerStore);
  private readonly platformId = inject(PLATFORM_ID);

  /** false while the page is covered by another one (Ionic keeps it alive): no requests then */
  public readonly active = input(true);

  private readonly container = viewChild.required<ElementRef<HTMLElement>>('map');
  private leaflet?: typeof import('leaflet');
  private map?: L.Map;
  private overlay?: L.LayerGroup;
  private moveTimer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private resizeObserver?: ResizeObserver;
  private destroyed = false;

  protected readonly updatedAt = computed(() => {
    const at = this.store.airTrafficAt();
    return at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  });
  protected readonly message = computed(() => {
    switch (this.store.airTrafficError()) {
      case 'limit': return this.store.i18n.trafficLimit();
      case 'failed': return this.store.i18n.trafficError();
      default: return '';
    }
  });

  private readonly onVisible = () => this.refresh();

  constructor() {
    afterNextRender(() => {
      void this.init().catch(err => console.warn('FlightTrackerTraffic: map init failed', err));
    });
    effect(() => {
      this.store.airTraffic();
      untracked(() => this.draw());
    });
    effect(() => {
      if (this.active()) untracked(() => this.refresh());
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.moveTimer);
      clearInterval(this.refreshTimer);
      this.resizeObserver?.disconnect();
      if (isPlatformBrowser(this.platformId)) document.removeEventListener('visibilitychange', this.onVisible);
      this.map?.remove();
      this.map = undefined;
    });
  }

  private async init(): Promise<void> {
    // leaflet is CJS: the production chunk exposes it only as `default` (see okr-leaflet-map)
    const mod = await loadLeaflet();
    if (this.destroyed) return;
    const Lf = this.leaflet = (mod as { default?: typeof import('leaflet') }).default ?? mod;
    const el = this.container().nativeElement;
    const map = Lf.map(el, { minZoom: 5, maxZoom: 14, worldCopyJump: true });
    map.attributionControl.setPrefix(false);
    Lf.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 14, attribution: MAP_ATTRIBUTION }).addTo(map);
    this.overlay = Lf.layerGroup([], { attribution: DATA_ATTRIBUTION }).addTo(map);
    // coming back from the other segment: where the member left the map
    const view = this.store.mapView();
    map.setView(view ? [view.lat, view.lng] : SWITZERLAND, view?.zoom ?? START_ZOOM);
    this.map = map;

    map.on('moveend', () => {
      const center = map.getCenter();
      this.store.setMapView({ lat: center.lat, lng: center.lng, zoom: map.getZoom() });
      clearTimeout(this.moveTimer);
      this.moveTimer = setTimeout(() => this.refresh(), MOVE_DEBOUNCE_MS);
    });
    this.resizeObserver = new ResizeObserver(() => this.map?.invalidateSize());
    this.resizeObserver.observe(el);
    this.refreshTimer = setInterval(() => this.refresh(), REFRESH_MS);
    document.addEventListener('visibilitychange', this.onVisible);
    this.draw();
    this.refresh();
  }

  /** The store asks the server only for a new region or when the positions are two minutes old. */
  private refresh(): void {
    if (!this.map || !this.active() || document.hidden) return;
    const center = this.map.getCenter();
    void this.store.loadAirTraffic(center.lat, center.lng, REFRESH_MS);
  }

  private draw(): void {
    const Lf = this.leaflet;
    const overlay = this.overlay;
    const traffic = this.store.airTraffic();
    if (!Lf || !overlay || !traffic) return;
    overlay.clearLayers();
    Lf.circle([traffic.center.lat, traffic.center.lng], {
      radius: AIR_TRAFFIC_RADIUS_M, color: '#1565c0', weight: 1, opacity: 0.5, dashArray: '4 6', fill: false, interactive: false,
    }).addTo(overlay);
    for (const aircraft of traffic.aircraft) {
      Lf.marker([aircraft.lat, aircraft.lng], {
        icon: Lf.divIcon({ className: 'okr-aircraft', html: planeSvg(aircraft), iconSize: [24, 24], iconAnchor: [12, 12] }),
        title: aircraft.callsign || aircraft.registration || aircraft.hex,
        keyboard: false,
      }).bindPopup(() => this.popup(aircraft)).addTo(overlay);
    }
  }

  /** Text nodes only: callsigns and registrations come from outside. */
  private popup(aircraft: Aircraft): HTMLElement {
    const i18n = this.store.i18n;
    const box = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = aircraft.callsign || aircraft.registration || aircraft.hex;
    box.appendChild(title);
    const line = (label: string, value: string) => {
      if (!value) return;
      const row = document.createElement('div');
      row.textContent = `${label}: ${value}`;
      box.appendChild(row);
    };
    const round = (value: number | null, unit: string) => (value === null ? '' : `${Math.round(value).toLocaleString('de-CH')} ${unit}`);
    line(i18n.registration(), aircraft.registration);
    line(i18n.aircraft(), aircraft.type);
    line(i18n.altitude(), aircraft.onGround ? i18n.onGround() : round(aircraft.altitudeFt, 'ft'));
    line(i18n.speed(), round(aircraft.speedKn, 'kn'));
    line(i18n.direction(), aircraft.track === null ? '' : `${Math.round(aircraft.track)}°`);
    return box;
  }
}
