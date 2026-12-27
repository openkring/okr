import { CUSTOM_ELEMENTS_SCHEMA, Component, OnDestroy, PLATFORM_ID, computed, effect, inject, input, output, signal } from '@angular/core';
import { IonItem, IonLabel, IonList, IonSearchbar, IonSegment, IonSegmentButton } from '@ionic/angular';

import { ENV, googleMapsKey } from '@okr/shared-config';
import { ensureNativeMapTransparency, isBrowser } from '@okr/shared-util-angular';
import { LocationModel } from '@okr/shared-models';
import { TripI18n } from '@okr/trip-util';

@Component({
  selector: 'okr-location-select',
  standalone: true,
  imports: [
    IonSegment, IonSegmentButton, IonLabel,
    IonSearchbar, IonList, IonItem,
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <ion-segment [value]="view()" (ionChange)="onViewChange($event)">
      <ion-segment-button value="list">
        <ion-label>{{ i18n().location_view_list() }}</ion-label>
      </ion-segment-button>
      <ion-segment-button value="map">
        <ion-label>{{ i18n().location_view_map() }}</ion-label>
      </ion-segment-button>
    </ion-segment>

    @if (view() === 'list') {
      <ion-searchbar
        [value]="search()"
        (ionInput)="search.set($event.detail.value ?? '')"
        [placeholder]="i18n().location_search()"
        [debounce]="200"
      />
      <ion-list>
        @for (loc of filteredLocations(); track loc.okey) {
          <ion-item
            button
            [color]="selectedKey() === loc.okey ? 'primary' : ''"
            (click)="select(loc.okey)"
          >
            <ion-label>{{ loc.name }}</ion-label>
          </ion-item>
        }
        @if (selectedKey()) {
          <ion-item button (click)="select('')">
            <ion-label color="medium">{{ i18n().location_empty() }}</ion-label>
          </ion-item>
        }
      </ion-list>
    } @else {
      <capacitor-google-map id="location-select-map" style="display: block; width: 100%; height: 300px;" />
    }
  `,
})
export class LocationSelect implements OnDestroy {
  private readonly env = inject(ENV);
  private readonly platformId = inject(PLATFORM_ID);

  public readonly locations = input.required<LocationModel[]>();
  public readonly selectedKey = input<string>('');
  public readonly i18n = input.required<TripI18n>();
  public readonly locationChange = output<string>();

  protected readonly view = signal<'list' | 'map'>('list');
  protected readonly search = signal('');

  private map: any;
  /** Set on destroy: a map whose create() resolves afterwards must be torn down, not used (KRING-R). */
  private destroyed = false;

  constructor() {
    effect(() => {
      if (this.view() === 'map' && !this.map) {
        setTimeout(() => this.loadMap().catch(err => console.warn('LocationSelect: map failed', err)), 50);
      }
    });
  }

  protected filteredLocations = computed(() => {
    const term = this.search().toLowerCase();
    return this.locations().filter(l => !term || l.name.toLowerCase().includes(term));
  });

  protected select(okey: string): void {
    this.locationChange.emit(okey);
  }

  protected onViewChange(event: CustomEvent): void {
    this.view.set(event.detail.value as 'list' | 'map');
  }

  private async loadMap(): Promise<void> {
    if (!isBrowser(this.platformId) || this.destroyed) return;
    // awaited here: the plugin chunk can arrive after the map view was opened (SCS-RN)
    const { GoogleMap, MapType } = await import('@capacitor/google-maps');
    const mapEl = document.getElementById('location-select-map');
    if (!mapEl || this.destroyed) return;

    ensureNativeMapTransparency(); // Android draws the map beneath the WebView
    const map = await GoogleMap.create({
      id: 'location-select-map',
      element: mapEl,
      apiKey: googleMapsKey(this.env.services),
      config: { center: { lat: 47.5, lng: 8.5 }, zoom: 10 },
    });
    if (this.destroyed) {
      await map.destroy().catch(() => undefined);
      return;
    }
    this.map = map;
    await map.setMapType(MapType.Normal);

    for (const loc of this.locations()) {
      if (!loc.latitude && !loc.longitude) continue;
      if (this.destroyed) return;
      await map.addMarker({
        coordinate: { lat: loc.latitude, lng: loc.longitude },
        title: loc.name,
      });
    }

    if (this.destroyed) return;
    await map.setOnMarkerClickListener(async (marker: any) => {
      const loc = this.locations().find(l => l.name === marker.title);
      if (loc) this.select(loc.okey);
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    // the native map may already be gone ("Map not found for provided id.") — never an unhandled rejection
    this.map?.destroy().catch(() => undefined);
  }
}
