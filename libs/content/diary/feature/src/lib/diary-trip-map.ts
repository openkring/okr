import { Component, computed, inject, input, linkedSignal, output, resource } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';

import { formatDiaryDate, mainLocation, tripMapPoints, TripMapPoint, tripRouteMapData } from '@okr/content-diary-util';
import { LocationService } from '@okr/location-data-access';
import { DiaryModel, TripModel } from '@okr/shared-models';
import { RouteMap, TileSource } from '@okr/shared-ui';
import { resourceParams } from '@okr/shared-util-angular';

interface Coordinates { lat: number; lng: number }

/** The same OpenStreetMap raster tiles the diary's maps used before (`okr-leaflet-map` tiles="osm"). */
const OSM_TILES: TileSource = {
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  maxNativeZoom: 19,
  attribution: '© OpenStreetMap',
};

/**
 * The route map of a travel trip (spec 1.34): the diary entries are treated like the journal's footprints
 * (spec 1.113 §9.1) — one pin per located entry, connected in date order by the journal's dashed route line
 * (`okr-route-map`), plus a pin for each further place of an entry and for the trip's own locations.
 * A tap on an entry's pin emits its okey; a trip-own location opens nothing.
 *
 * Privacy: it reads only the author's own `diaries` (already loaded by the caller) and the `locations` they
 * point to, and stores nothing — the map has the diary's class (`T2`, author-only).
 * Leaflet loads lazily inside `okr-route-map`. Renders nothing while no entry has a position.
 */
@Component({
  selector: 'okr-diary-trip-map',
  standalone: true,
  imports: [RouteMap],
  styles: [`
    :host { display: block; }
    .trip-map { position: relative; height: 40vh; min-height: 240px; }
  `],
  template: `
    @if (map().pins.length > 0) {
      <div class="trip-map">
        <okr-route-map [route]="map().route" [pins]="map().pins" [tiles]="tiles" (pinClicked)="onPin($event)" />
      </div>
    }
  `,
})
export class DiaryTripMap {
  private readonly locationService = inject(LocationService);

  public readonly trip = input<TripModel | undefined>(undefined);
  public readonly entries = input<DiaryModel[]>([]);
  public readonly entryClicked = output<string>();

  protected readonly tiles = OSM_TILES;

  /** Coordinates of every location the map needs (entries + trip-own), read once per key set. */
  private readonly coordsResource = resource({
    params: resourceParams(() => {
      const keys = new Set<string>();
      for (const entry of this.entries()) for (const location of entry.locations ?? []) if (location.key) keys.add(location.key);
      for (const location of this.trip()?.locations ?? []) if (location?.key) keys.add(location.key);
      return { keys: [...keys].sort() };
    }),
    loader: ({ params }) => this.readCoordinates(params.keys),
  });

  public readonly isLoading = computed(() => this.coordsResource.isLoading());

  /** the last loaded coordinates — kept while the resource reloads, so the map does not flicker away */
  private readonly coords = linkedSignal<Map<string, Coordinates> | undefined, Map<string, Coordinates>>({
    source: () => this.coordsResource.value(),
    computation: (value, previous) => value ?? previous?.value ?? new Map<string, Coordinates>(),
  });

  public readonly points = computed((): TripMapPoint[] => {
    const coords = this.coords();
    const entries = this.entries().map(entry => {
      const mainKey = mainLocation(entry)?.key;
      const c = mainKey ? coords.get(mainKey) : undefined;
      // pin label = date + entry title
      const title = [formatDiaryDate(entry.date), entry.title].filter(part => !!part).join(' · ');
      return { date: entry.date, okey: entry.okey, title, lat: c?.lat, lng: c?.lng };
    });
    const own = (this.trip()?.locations ?? []).flatMap(location => {
      const c = location?.key ? coords.get(location.key) : undefined;
      return c ? [{ lat: c.lat, lng: c.lng, title: location.name1 || location.label || '' }] : [];
    });
    // every further keyed location of an entry is an extra pin (not part of the route)
    const extra = this.entries().flatMap(entry => (entry.locations ?? []).slice(1).flatMap(location => {
      const c = location.key ? coords.get(location.key) : undefined;
      return c ? [{ lat: c.lat, lng: c.lng, title: location.name1 || location.label || '', date: entry.date, diaryKey: entry.okey }] : [];
    }));
    return tripMapPoints(entries, own, extra);
  });

  protected readonly map = computed(() => tripRouteMapData(this.points()));

  protected onPin(key: string): void {
    if (key) this.entryClicked.emit(key);
  }

  /** Bounded like `DiaryStore.coordinatesOf`: a location stream that never emits must not hang the map. */
  private async readCoordinates(keys: string[]): Promise<Map<string, Coordinates>> {
    const result = new Map<string, Coordinates>();
    await Promise.all(keys.map(async key => {
      const record = await firstValueFrom(this.locationService.read(key).pipe(timeout(5000))).catch(() => undefined);
      const lat = record?.latitude;
      const lng = record?.longitude;
      if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
        result.set(key, { lat, lng });
      }
    }));
    return result;
  }
}
