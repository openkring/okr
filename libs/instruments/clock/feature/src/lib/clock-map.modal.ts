import { Component, DestroyRef, ElementRef, PLATFORM_ID, computed, effect, inject, input, viewChild } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { IonContent, IonNote } from '@ionic/angular';
import type * as L from 'leaflet';

import { Header, loadLeaflet } from '@okr/shared-ui';
import {
  bandOfOffset, deviceTimeZone, formatUtcOffset, formatZoneTime, isDayBand, utcBands, zoneOffsetMinutes,
} from '@okr/instruments-clock-util';

import { ClockStore } from './clock.store';

/**
 * The time-zone map of the Weltuhr: 15° UTC bands over OpenStreetMap (real zone borders are «Later»), night bands
 * shaded, the band of the selected location highlighted, every chosen location as a pin with its local time.
 * Leaflet is imported only when the map opens.
 */
@Component({
  selector: 'okr-clock-map-modal',
  standalone: true,
  imports: [Header, IonContent, IonNote],
  styles: [`
    .wrap { display: flex; flex-direction: column; height: 100%; }
    .map { flex: 1; min-height: 300px; }
    ion-note { display: block; padding: 8px 16px; }
    :host ::ng-deep .okr-band-label { font-size: 11px; font-weight: 600; color: #222; text-shadow: 0 0 3px #fff, 0 0 3px #fff; white-space: nowrap; }
  `],
  template: `
    <okr-header [i18n]="{ title: store.i18n.map_title() }" [isModal]="true" />
    <ion-content [scrollY]="false">
      <div class="wrap">
        <div #map class="map"></div>
        <ion-note>{{ store.i18n.map_hint() }}</ion-note>
      </div>
    </ion-content>
  `,
})
export class ClockMapModal {
  protected readonly store = inject(ClockStore);
  private readonly platformId = inject(PLATFORM_ID);

  /** The location whose band is highlighted; '' = this device's zone. */
  public readonly selectedKey = input('');

  private readonly container = viewChild.required<ElementRef<HTMLElement>>('map');
  private leaflet?: typeof import('leaflet');
  private map?: L.Map;
  private overlay?: L.LayerGroup;
  private destroyed = false;

  /** Redrawn once a minute: the local times and the night shading move. */
  private readonly minute = computed(() => Math.floor(this.store.now() / 60_000));

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.map?.remove();
    });
    effect(() => {
      const el = this.container().nativeElement;
      if (isPlatformBrowser(this.platformId) && !this.map) void this.init(el);
    });
    effect(() => {
      this.minute();
      this.store.world();
      this.selectedKey();
      this.draw();
    });
  }

  private async init(el: HTMLElement): Promise<void> {
    // leaflet is CJS: the production chunk exposes it only as `default` (see okr-leaflet-map)
    const mod = await loadLeaflet();
    this.leaflet = (mod as { default?: typeof import('leaflet') }).default ?? mod;
    if (this.destroyed || this.map) return;
    const map = this.leaflet.map(el, { worldCopyJump: false, minZoom: 1, maxBounds: [[-85, -200], [85, 200]] });
    this.leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 10, attribution: '© OpenStreetMap' }).addTo(map);
    this.overlay = this.leaflet.layerGroup().addTo(map);
    this.map = map;
    const selected = this.store.world().find((e) => e.locationKey === this.selectedKey());
    map.setView(selected ? [selected.latitude, selected.longitude] : [30, 10], 2);
    // the modal is still animating in: let Leaflet measure its final size
    setTimeout(() => this.map?.invalidateSize(), 350);
    this.draw();
  }

  private draw(): void {
    const Lf = this.leaflet;
    const overlay = this.overlay;
    if (!Lf || !overlay) return;
    overlay.clearLayers();
    const date = new Date(this.store.now());
    const selected = this.store.world().find((e) => e.locationKey === this.selectedKey());
    const zone = selected?.timezone ?? deviceTimeZone();
    const highlighted = bandOfOffset(zoneOffsetMinutes(zone, date));
    const primary = getComputedStyle(document.documentElement).getPropertyValue('--ion-color-primary').trim() || '#3880ff';

    for (const band of utcBands()) {
      const isSelected = band.hours === highlighted;
      const night = !isDayBand(band, date);
      Lf.rectangle([[-85, band.west], [85, band.east]], {
        stroke: true, weight: 0.5, color: '#666', opacity: 0.5,
        fillColor: isSelected ? primary : night ? '#1a237e' : '#ffffff',
        fillOpacity: isSelected ? 0.35 : night ? 0.25 : (band.hours % 2 === 0 ? 0.08 : 0.0),
        interactive: false,
      }).addTo(overlay);
      Lf.marker([70, (band.west + band.east) / 2], {
        interactive: false,
        icon: Lf.divIcon({ className: 'okr-band-label', html: formatUtcOffset(band.hours * 60), iconSize: [48, 14], iconAnchor: [24, 7] }),
      }).addTo(overlay);
    }

    for (const entry of this.store.world()) {
      if (!entry.latitude && !entry.longitude) continue;
      const isSelected = entry.locationKey === selected?.locationKey;
      Lf.circleMarker([entry.latitude, entry.longitude], {
        radius: isSelected ? 8 : 6, color: '#fff', weight: 2, fillColor: primary, fillOpacity: 1,
      })
        // location names are user text: a text node, never HTML (Leaflet renders a string tooltip as innerHTML)
        .bindTooltip(this.label(`${entry.name} ${formatZoneTime(entry.timezone, date)}`), { permanent: true, direction: 'right', offset: [8, 0] })
        .addTo(overlay);
    }
  }

  private label(text: string): HTMLElement {
    const span = document.createElement('span');
    span.textContent = text;
    return span;
  }
}
