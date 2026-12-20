import { DecimalPipe } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, Component, OnDestroy, PLATFORM_ID, computed, effect, inject } from '@angular/core';
import {
  IonBadge, IonButton, IonButtons, IonContent, IonHeader,
  IonIcon, IonInput, IonItem, IonLabel, IonMenuButton, IonNote,
  IonTitle, IonToolbar, ModalController, ViewDidEnter
} from '@ionic/angular';

import { ENV, googleMapsKey } from '@okr/shared-config';
import { ensureNativeMapTransparency, isBrowser } from '@okr/shared-util-angular';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Spinner } from '@okr/shared-ui';

import { FlightInfoResponse } from '@okr/mobility-flighttracker-data-access';
import { FlightDetailModal } from './flighttracker-detail.modal';
import { FlightTrackerStore } from './flighttracker.store';

function planeIconUrl(direction: number): string {
  const deg = Number.isFinite(direction) ? direction : 0;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="36" height="36">' +
    `<g transform="rotate(${deg}, 12, 12)">` +
    '<path fill="#3880ff" d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/>' +
    '</g></svg>';
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

function zoomForBounds(latSpan: number, lngSpan: number): number {
  const span = Math.max(latSpan, lngSpan);
  if (span === 0) return 5;
  return Math.min(13, Math.max(2, Math.round(Math.log2(360 / span)) - 1));
}

@Component({
  selector: 'okr-flighttracker-search',
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  providers: [FlightTrackerStore],
  styles: [`
    .map-container {
      width: 100%;
      height: calc(100% - 44px);
      min-height: 300px;
      position: relative;
    }
    capacitor-google-map {
      width: 100%;
      height: 100%;
      display: block;
    }
    .map-prompt {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(0,0,0,0.04);
      z-index: 10;
      pointer-events: none;
    }
  `],
  imports: [
    DecimalPipe, SvgIconPipe,
    Spinner,
    IonHeader, IonToolbar, IonTitle, IonButtons, IonMenuButton,
    IonButton, IonIcon, IonInput, IonItem, IonLabel, IonNote,
    IonBadge, IonContent
  ],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.i18n.title() }}</ion-title>
      </ion-toolbar>

      <ion-toolbar>
        <ion-item lines="none">
          <ion-input
            type="text"
            [value]="flightNumber()"
            [placeholder]="store.i18n.placeholder()"
            (ionInput)="onFlightNumberInput($event)"
            (keyup.enter)="onSearch()"
          />
          <ion-input
            type="date"
            [value]="date()"
            (ionInput)="onDateInput($event)"
            style="max-width: 145px"
          />
          <ion-button slot="end" (click)="onSearch()" [disabled]="isLoading() || !flightNumber().trim()">
            {{ store.i18n.button() }}
          </ion-button>
          <ion-button slot="end" fill="outline" (click)="onReload()" [disabled]="isLoading() || !flightData()">
            <ion-icon slot="icon-only" src="{{'reload' | svgIcon}}" />
          </ion-button>
        </ion-item>
      </ion-toolbar>

      @if (flightData(); as fd) {
        <ion-toolbar>
          <ion-item lines="none">
            <ion-badge [color]="statusColor(fd.status)" slot="start">{{ fd.status }}</ion-badge>
            <ion-label>{{ fd.flightNumber }} &nbsp; {{ fd.departure.iata }} → {{ fd.arrival.iata }}</ion-label>
            @if (fd.live) {
              <ion-label slot="end" class="ion-hide-sm-down">
                {{ fd.live.altitude | number:'1.0-0' }} ft &nbsp;·&nbsp;
                {{ fd.live.speed_horizontal | number:'1.0-0' }} kn &nbsp;·&nbsp;
                {{ fd.live.direction }}°
              </ion-label>
            }
          </ion-item>
        </ion-toolbar>
      }
    </ion-header>

    <ion-content>
      @if (isLoading()) {
        <okr-spinner />
      }
      @if (error(); as err) {
        <ion-note color="danger" style="padding: 12px; display: block;">{{ err }}</ion-note>
      }
      <div class="map-container">
        @if (!flightData() && !isLoading()) {
          <div class="map-prompt">
            <ion-note>{{ store.i18n.prompt() }}</ion-note>
          </div>
        }
        <capacitor-google-map [id]="mapId" />
      </div>
    </ion-content>
  `
})
export class FlightTrackerSearch implements ViewDidEnter, OnDestroy {
  private readonly env = inject(ENV);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly modalController = inject(ModalController);

  protected readonly store = inject(FlightTrackerStore);
  protected readonly flightNumber = computed(() => this.store.flightNumber());
  protected readonly date = computed(() => this.store.date());
  protected readonly flightData = computed(() => this.store.flightData());
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly error = computed(() => this.store.error());

  protected readonly mapId = 'okr-flighttracker-map';

  private map: any;
  private markerIds: string[] = [];
  private planeMarkerId: string | null = null;
  private polylineIds: string[] = [];
  private resizeObserver?: ResizeObserver;
  /** Set on destroy: a map whose create() resolves afterwards must be torn down, not used (BKA-9). */
  private destroyed = false;
  /** The page can be entered again while it is cached: the map is created only once. */
  private mapRequested = false;

  constructor() {
    effect(() => {
      const data = this.store.flightData();
      if (this.map) {
        // a native call on a map that is gone rejects with "Map not found for provided id."
        this.onFlightDataChanged(data).catch(err => console.warn('FlightTrackerSearch: map update failed', err));
      }
    });
  }

  /**
   * Not ngAfterViewInit: GoogleMap.create() listens to the page's enter events at once, but builds the
   * native map only 200ms later. An enter event in between makes the plugin call onDisplay on a map that
   * does not exist yet, an unhandled "Map not found for provided id." that no catch here can reach (KRING-R).
   */
  public async ionViewDidEnter(): Promise<void> {
    if (this.mapRequested || !isBrowser(this.platformId)) return;
    this.mapRequested = true;
    try {
      await this.loadMap();
    } catch (err) {
      console.warn('FlightTrackerSearch: map init failed', err);
      this.mapRequested = !!this.map; // no map yet: try again on the next enter
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    const map = this.map;
    this.map = undefined;
    // fire-and-forget: the native map may already be gone, which would surface as an unhandled rejection
    map?.destroy().catch(() => undefined);
    this.resizeObserver?.disconnect();
  }

  protected onFlightNumberInput(event: Event): void {
    this.store.setFlightNumber((event as CustomEvent).detail.value ?? '');
  }

  protected onDateInput(event: Event): void {
    this.store.setDate((event as CustomEvent).detail.value ?? '');
  }

  protected onSearch(): void {
    void this.store.search();
  }

  protected onReload(): void {
    void this.store.reload();
  }

  protected statusColor(status: string): string {
    switch (status) {
      case 'active': return 'success';
      case 'scheduled': return 'primary';
      case 'landed': return 'medium';
      case 'cancelled': return 'danger';
      default: return 'warning';
    }
  }

  private async loadMap(): Promise<void> {
    const mapRef = document.getElementById(this.mapId);
    if (!mapRef) return;
    await this.waitForMapDimensions(mapRef);
    if (this.destroyed) return;
    const { GoogleMap, MapType } = await import('@capacitor/google-maps');
    ensureNativeMapTransparency(); // Android draws the map beneath the WebView
    const map = await GoogleMap.create({
      id: this.mapId,
      element: mapRef,
      apiKey: googleMapsKey(this.env.services),
      config: { center: { lat: 47.5, lng: 8.7 }, zoom: 4 },
      // the id is fixed: without forceCreate, iOS silently keeps a stale native map under the same id
      forceCreate: true,
    });
    if (this.destroyed) {
      // the page was left while create() was pending (it waits ≥200ms) — do not leak the native map
      await map.destroy().catch(() => undefined);
      return;
    }
    this.map = map;
    await this.map.setMapType(MapType.Normal);
    await this.map.setOnMarkerClickListener(async (event: any) => {
      if (event.markerId === this.planeMarkerId) {
        await this.openDetailModal();
      }
    });
    const data = this.store.flightData();
    if (data) {
      await this.onFlightDataChanged(data);
    }
  }

  private async onFlightDataChanged(data: FlightInfoResponse | null): Promise<void> {
    if (!this.map) return;
    await this.clearMarkers();
    if (!data) return;
    await this.addAirportMarker(data.departure.lat, data.departure.lng, data.departure.iata, data.departure.airport);
    await this.addAirportMarker(data.arrival.lat, data.arrival.lng, data.arrival.iata, data.arrival.airport);
    if (data.live) {
      this.planeMarkerId = await this.map.addMarker({
        coordinate: { lat: data.live.latitude, lng: data.live.longitude },
        title: data.flightNumber,
        snippet: `${data.live.altitude.toFixed(0)} ft · ${data.live.speed_horizontal.toFixed(0)} kn`,
        iconUrl: planeIconUrl(data.live.direction),
      });
      this.markerIds.push(this.planeMarkerId!);
    }
    await this.fitCameraToMarkers(data);
    await this.drawRoute(data);
  }

  private async addAirportMarker(
    lat: number | undefined,
    lng: number | undefined,
    title: string,
    snippet: string
  ): Promise<void> {
    if (lat == null || lng == null) return;
    const id = await this.map.addMarker({ coordinate: { lat, lng }, title, snippet });
    this.markerIds.push(id);
  }

  private async clearMarkers(): Promise<void> {
    if (this.polylineIds.length > 0) {
      try { await this.map.removePolylines(this.polylineIds); } catch { /* ignore */ }
      this.polylineIds = [];
    }
    for (const id of this.markerIds) {
      try { await this.map.removeMarker(id); } catch { /* ignore */ }
    }
    this.markerIds = [];
    this.planeMarkerId = null;
  }

  private async fitCameraToMarkers(data: FlightInfoResponse): Promise<void> {
    const lats: number[] = [];
    const lngs: number[] = [];
    if (data.departure.lat != null && data.departure.lng != null) {
      lats.push(data.departure.lat); lngs.push(data.departure.lng);
    }
    if (data.arrival.lat != null && data.arrival.lng != null) {
      lats.push(data.arrival.lat); lngs.push(data.arrival.lng);
    }
    if (data.live) {
      lats.push(data.live.latitude); lngs.push(data.live.longitude);
    }
    if (lats.length === 0) return;
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const zoom = zoomForBounds(maxLat - minLat, maxLng - minLng);
    await this.map.setCamera({
      coordinate: { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 },
      zoom,
    });
  }

  private async drawRoute(data: FlightInfoResponse): Promise<void> {
    const dep = data.departure;
    const arr = data.arrival;
    if (dep.lat == null || dep.lng == null || arr.lat == null || arr.lng == null) return;

    const polylines: any[] = [];

    if (data.live) {
      polylines.push({
        path: [
          { lat: dep.lat, lng: dep.lng },
          { lat: data.live.latitude, lng: data.live.longitude },
        ],
        geodesic: true,
        strokeColor: '#3880ff',
        strokeWeight: 3,
      });
      polylines.push({
        path: [
          { lat: data.live.latitude, lng: data.live.longitude },
          { lat: arr.lat, lng: arr.lng },
        ],
        geodesic: true,
        strokeColor: '#3880ff',
        strokeWeight: 2,
        strokeOpacity: 0.35,
      });
    } else {
      polylines.push({
        path: [
          { lat: dep.lat, lng: dep.lng },
          { lat: arr.lat, lng: arr.lng },
        ],
        geodesic: true,
        strokeColor: '#3880ff',
        strokeWeight: 2,
        strokeOpacity: 0.35,
      });
    }

    try {
      const result = await this.map.addPolylines(polylines);
      this.polylineIds.push(...(result?.ids ?? []));
    } catch { /* ignore */ }
  }

  private async openDetailModal(): Promise<void> {
    const data = this.store.flightData();
    if (!data) return;
    const modal = await this.modalController.create({
      component: FlightDetailModal,
      componentProps: { data },
    });
    await modal.present();
  }

  private waitForMapDimensions(mapRef: HTMLElement): Promise<void> {
    return new Promise((resolve, reject) => {
      const maxTimeout = 2000;
      this.resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0].contentRect;
        if (rect.width > 0 && rect.height > 0) {
          this.resizeObserver?.disconnect();
          resolve();
        }
      });
      this.resizeObserver.observe(mapRef);
      setTimeout(() => {
        const rect = mapRef.getBoundingClientRect();
        this.resizeObserver?.disconnect();
        if (rect.width > 0 && rect.height > 0) resolve();
        else reject(new Error('Map element has no dimensions after 2s'));
      }, maxTimeout);
    });
  }
}
