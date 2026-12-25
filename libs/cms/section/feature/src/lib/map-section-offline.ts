import { Component, computed, input } from '@angular/core';

import { MapPin } from '@okr/cms-section-util';
import { RouteMap, RoutePlanStop, TileSource } from '@okr/shared-ui';

/** Switzerland: shown until (or unless) the centre or a pin is known */
const FALLBACK_VIEW = { center: [46.8, 8.2] as [number, number], zoom: 7 };

/**
 * The map of a map section without a network: the maps downloaded on the device (without any, the bundled outline of the
 * world) with the same centre, zoom and pins as the Google map. Rendered in a `@defer` block only.
 */
@Component({
  selector: 'okr-map-section-offline',
  imports: [RouteMap],
  styles: [`:host { display: block; height: 100%; }`],
  template: `<okr-route-map [tiles]="tiles()" [center]="view().center" [zoom]="view().zoom" [planStops]="stops()" />`,
})
export class MapSectionOffline {
  public readonly tiles = input<TileSource[]>([]);
  public readonly center = input<[number, number] | undefined>(undefined);
  public readonly zoom = input.required<number>();
  public readonly pins = input<MapPin[]>([]);

  /** the centre; unknown on this device = the middle of the pins */
  protected readonly view = computed(() => {
    const center = this.center();
    const pins = this.pins();
    if (center) return { center, zoom: this.zoom() };
    if (pins.length === 0) return FALLBACK_VIEW;
    const middle = (values: number[]): number => (Math.min(...values) + Math.max(...values)) / 2;
    return { center: [middle(pins.map((p) => p.lat)), middle(pins.map((p) => p.lng))] as [number, number], zoom: this.zoom() };
  });

  /** a dot with title and details on tap */
  protected readonly stops = computed<RoutePlanStop[]>(() => this.pins().map((p) => (
    { key: p.id, lat: p.lat, lng: p.lng, label: p.title, detail: p.snippet, skipped: false })));
}
