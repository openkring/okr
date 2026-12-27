
import { AfterViewInit, afterNextRender, CUSTOM_ELEMENTS_SCHEMA, Component, Injector, OnDestroy, PLATFORM_ID, computed, effect, inject, input, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { IonButton, IonCard, IonCardContent, IonIcon } from '@ionic/angular';
import { catchError, firstValueFrom, of } from 'rxjs';

import { MAP_READER_I18N_KEYS, mapEffectiveZoom, mapPinsOf, mapShowsLocateButton, MapPin, MapReaderI18n, mapLocationKeysOf } from '@okr/cms-section-util';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';

import { AppStore } from '@okr/shared-feature';
import { LocationCollection, LocationModel, MAP_CONFIG_SHAPE, MapSection } from '@okr/shared-models';
import { debugMessage, die } from '@okr/shared-util-core';
import { googleMapsKey } from '@okr/shared-config';
import { ensureNativeMapTransparency, isBrowser, whenIonPageEntered } from '@okr/shared-util-angular';
import { FirestoreService } from '@okr/shared-data-access';
import { OptionalCardHeader, TileSource } from '@okr/shared-ui';

import { MapSectionOffline } from './map-section-offline';

// Type alias for Position from @capacitor/geolocation
type CapacitorPosition = {
  timestamp: number;
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number;
    altitudeAccuracy: number | null | undefined;
    altitude: number | null;
    speed: number | null;
    heading: number | null;
  };
};

/**
 * A Google map with the pins of its locations. Without a network it shows the maps downloaded on the device instead
 * (native app), with the same centre, zoom and pins, and goes back to Google when the connection returns.
 */
@Component({
  selector: 'okr-map-section',
  standalone: true,
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important;}
    .error-message { padding: 8px 16px; color: var(--ion-color-danger); font-size: 0.9rem; }
    .map-container {
      width: 100%;
      height: 400px;
      min-height: 400px;
      display: block;
    }
    capacitor-google-map {
      width: 100%;
      height: 100%;
      display: block;
    }
  `],
  imports: [
    IonButton, IonCard, IonCardContent, IonIcon, MapSectionOffline, OptionalCardHeader, SvgIconPipe
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <ion-card>
      <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition" [title]="title()" [subTitle]="subTitle()" />
      <ion-card-content>
        @if(locationError()) {
          <div class="error-message">
            {{ locationError() }}
          </div>
        }
        @if(showLocateButton()) {
          <ion-button size="small" fill="clear" (click)="triggerGeolocation()">
            <ion-icon slot="start" src="{{ 'location' | svgIcon }}" aria-hidden="true" />{{ i18n.map_locate() }}
          </ion-button>
        }
        <div class="map-container">
          @if (offline()) {
            @defer (on immediate) {
              <okr-map-section-offline [tiles]="offlineTiles()" [center]="offlineCenter()" [zoom]="zoom()" [pins]="offlinePins()" />
            }
          } @else {
            <capacitor-google-map [id]="mapId" />
          }
        </div>
      </ion-card-content>
    </ion-card>
  `
})
export class MapSectionComponent implements AfterViewInit, OnDestroy {
  private readonly appStore = inject(AppStore);
  private readonly firestoreService = inject(FirestoreService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly injector = inject(Injector);
  protected readonly i18n = inject(I18nService).translateAll(MAP_READER_I18N_KEYS) as MapReaderI18n;

  // inputs
  public section = input.required<MapSection>();
  public editMode = input<boolean>(false);

  protected mapId: string;
  protected readonly locationError = signal<string | null>(null);

  private readonly mapConfig = computed(() => this.section()?.properties ?? MAP_CONFIG_SHAPE);
  private readonly centerLatitude = computed(() => this.mapConfig().centerLatitude);
  private readonly centerLongitude = computed(() => this.mapConfig().centerLongitude);
  protected readonly zoom = computed(() => mapEffectiveZoom(this.mapConfig()));
  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  protected readonly useCurrentLocation = computed(() => this.mapConfig().useCurrentLocationAsCenter);
  /** «Mein Standort»: its own setting, or (stored before the map editor) with the club's location as before */
  protected readonly showLocateButton = computed(() => mapShowsLocateButton(this.mapConfig()));
  /** the locations shown as pins; the key list is compared by value, so an unrelated change does not re-read them */
  private readonly locationKeys = computed(() => mapLocationKeysOf(this.mapConfig()), { equal: (a, b) => a.join('|') === b.join('|') });
  private readonly pinFields = computed(() => this.mapConfig().pinFields?.join('|') ?? '');
  private readonly mapReady = signal(false);
  /** the offline map is shown instead of Google's */
  protected readonly offline = signal(false);
  protected readonly offlineTiles = signal<TileSource[]>([]);
  protected readonly offlineCenter = signal<[number, number] | undefined>(undefined);
  protected readonly offlinePins = signal<MapPin[]>([]);
  private readonly onOffline = (): void => void this.goOffline();
  private readonly onOnline = (): void => this.goOnline();
  private markerIds: string[] = [];
  private pinRun = 0;
  /** counts the switches between Google and the offline map; an older loadMap() still running stops */
  private loadRun = 0;

  private map: any; // GoogleMap instance - using any to avoid type issues with the dynamic import
  private resizeObserver: ResizeObserver | undefined;
  /** Set on destroy: a map whose create() resolves afterwards must be torn down, not used. */
  private destroyed = false;

  public constructor() {
    this.mapId = `okr-map-${Math.random().toString(36).substring(2)}`; // Unique per instance

    // pins: (re)drawn once the map is there and whenever the locations or their fields change
    effect(() => {
      const ready = this.mapReady() || this.offline();
      const keys = this.locationKeys();
      this.pinFields();
      if (ready) void this.renderPins(keys);
    });
    
    // Watch for editMode changes and update map configuration
    effect(() => {
      if (this.map && isBrowser(this.platformId)) {
        console.log('MapSectionComponent: editMode changed, updating map config', this.editMode());
        // Note: Google Maps API doesn't have a direct method to update these options after creation
        // We need to call setOptions if available, or recreate the map
        if (this.map.setOptions) {
          this.map.setOptions({
            gestureHandling: this.editMode() ? 'none' : 'auto',
            clickableIcons: !this.editMode(),
            disableDefaultUI: this.editMode(),
            draggable: !this.editMode(),
            zoomControl: !this.editMode(),
            scrollwheel: !this.editMode(),
            disableDoubleClickZoom: this.editMode(),
            keyboardShortcuts: !this.editMode()
          });
        }
      }
    });
  }

  async ngAfterViewInit(): Promise<void> {
    if (isBrowser(this.platformId)) {
      window.addEventListener('offline', this.onOffline);
      window.addEventListener('online', this.onOnline);
      const tiles = navigator.onLine ? undefined : await this.readTiles();
      if (tiles && !navigator.onLine) await this.showOffline(tiles);
      else await this.loadMap();
      await this.checkGeolocationStatus();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (isBrowser(this.platformId)) {
      window.removeEventListener('offline', this.onOffline);
      window.removeEventListener('online', this.onOnline);
    }
    // the native map may already be gone ("Map not found for provided id.") — never an unhandled rejection
    this.map?.destroy().catch(() => undefined);
    this.map = undefined; // a position or pins still being read must not reach the destroyed map
    this.resizeObserver?.disconnect();
  }

  /** The connection dropped: Google keeps only what it showed, so the downloaded maps take over — if there are any. */
  private async goOffline(): Promise<void> {
    if (this.offline()) return;
    const tiles = await this.readTiles();
    if (tiles.length > 0 && !navigator.onLine) await this.showOffline(tiles);
  }

  private goOnline(): void {
    if (!this.offline() || this.destroyed) return;
    this.offline.set(false);
    // Google's element is rendered again first
    afterNextRender(() => void this.loadMap().catch(() => undefined), { injector: this.injector }); // logged and handled in loadMap
  }

  private async showOffline(tiles: TileSource[]): Promise<void> {
    if (this.destroyed) return;
    const run = ++this.loadRun; // a Google map still being created is outdated
    this.offlineTiles.set(tiles);
    this.offline.set(true);
    const map = this.map;
    this.map = undefined;
    this.markerIds = [];
    this.mapReady.set(false);
    await map?.destroy().catch(() => undefined);
    // the map is on screen already: without a network the club's location may take seconds, or be missing on the device (0/0)
    const { lat, lng } = await this.configuredCenter();
    if (run === this.loadRun && (lat !== 0 || lng !== 0)) this.offlineCenter.set([lat, lng]);
  }

  private async readTiles(): Promise<TileSource[]> {
    if (!Capacitor.isNativePlatform()) return [];
    try {
      const { readOfflineTiles } = await import('./map-offline-tiles');
      return await readOfflineTiles(this.injector);
    } catch (error) {
      console.warn('MapSectionComponent.readTiles', error);
      return [];
    }
  }

  private async configuredCenter(): Promise<{ lat: number; lng: number }> {
    if (!this.useCurrentLocation()) return { lat: this.centerLatitude(), lng: this.centerLongitude() };
    const { coords } = await this.getDefaultPosition();
    return { lat: coords.latitude, lng: coords.longitude };
  }

  private async checkGeolocationStatus(): Promise<void> {
    if (!navigator.geolocation) {
      debugMessage('MapSectionComponent.checkGeolocationStatus: geolocation is not supported');
      return;
    }
    try {
      const status = await navigator.permissions.query({ name: 'geolocation' });
      debugMessage(`MapSectionComponent.checkGeolocationStatus: geolocation permission status:${status.state}`);
    } catch (error) {
      console.log('Permission query failed:', error);
    }
  }

  public async triggerGeolocation(): Promise<void> {
    if (this.editMode()) return;
    this.locationError.set(null);
    try {
      const position = await this.getCurrentPosition();
      await this.updateMapCenter(position.coords.latitude, position.coords.longitude);
    } catch (error: any) {
      this.locationError.set(this.i18n.map_locate_error());
      console.error('MapSectionComponent: Failed to get current position:', error.message);
      const defaultPosition = await this.getDefaultPosition();
      await this.updateMapCenter(defaultPosition.coords.latitude, defaultPosition.coords.longitude);
    }
  }

  private async updateMapCenter(lat: number, lng: number, zoom: number = this.zoom()): Promise<void> {
    if (this.offline()) this.offlineCenter.set([lat, lng]);
    if (!this.map) return;
    await this.map.setCamera({
      coordinate: { lat, lng },
      zoom
    });
  }

  /**
   * Load a map into the view.
   */
  private async loadMap(): Promise<void> {
    console.log('MapSectionComponent.loadMap: loading map with id ' + this.mapId);
    const run = ++this.loadRun;
    const mapRef = document.getElementById(this.mapId);
    if (!mapRef) die('MapSectionComponent.loadMap: Map element not found');

    // awaited here: the plugin chunk can arrive after the component on a slow connection (SCS-RN)
    const { GoogleMap, MapType } = await import('@capacitor/google-maps');

    // create() on a page that is still entering ends in an unhandled "Map not found for provided id." (KRING-R)
    await whenIonPageEntered(mapRef);
    if (this.destroyed) return;

    // Wait for valid map dimensions with retries
    await this.waitForMapDimensions(mapRef);

    const center = await this.configuredCenter();
    const zoom = this.zoom();

    if (this.destroyed || run !== this.loadRun) return;
    try {
      ensureNativeMapTransparency(); // Android draws the map beneath the WebView
      const map = await GoogleMap.create({
        id: this.mapId,
        element: mapRef,
        apiKey: googleMapsKey(this.appStore.env.services),
        config: {
          center,
          zoom
        }
      });
      if (this.destroyed || run !== this.loadRun) {
        // the section was removed, or went offline, while create() was pending — do not leak the native map
        await map.destroy().catch(() => undefined);
        return;
      }
      this.map = map;
      debugMessage(`MapSectionComponent.loadMap: map ${this.mapId} initialized successfully.`);
      await this.map.setMapType(MapType.Satellite);
      this.mapReady.set(true);
    } catch (error: any) {
      console.error(`MapSectionComponent.loadMap: failed to initialize map ${this.mapId}`, error);
      const tiles = await this.readTiles();
      if (run !== this.loadRun) return;
      if (tiles.length === 0) throw error;
      await this.showOffline(tiles);
    }
  }

  /**
   * Waits for the map element to have valid dimensions using ResizeObserver.
   * @param mapRef The map element reference.
   * @throws Error if dimensions are not valid after timeout.
   */
  private async waitForMapDimensions(mapRef: HTMLElement): Promise<void> {
    return new Promise((resolve, reject) => {
      const maxTimeout = 2000; // 2 seconds max wait

      this.resizeObserver = new ResizeObserver(entries => {
        const rect = entries[0].contentRect;
        debugMessage(`MapSectionComponent.waitForMapDimensions: Dimensions - width: ${rect.width}, height: ${rect.height}`);
        if (rect.width > 0 && rect.height > 0) {
          this.resizeObserver?.disconnect();
          resolve();
        }
      });

      this.resizeObserver.observe(mapRef);

      // Fallback timeout
      setTimeout(() => {
        const rect = mapRef.getBoundingClientRect();
        this.resizeObserver?.disconnect();
        debugMessage(`MapSectionComponent.waitForMapDimensions: Timeout check - width: ${rect.width}, height: ${rect.height}`);
        if (rect.width > 0 && rect.height > 0) {
          resolve();
        } else {
          reject(new Error(`MapSectionComponent.waitForMapDimensions: Failed to get valid map dimensions after ${maxTimeout}ms`));
        }
      }, maxTimeout);
    });
  }

  /**
   * This function asks the user for permission to access to current location (on iOS and Android, but not on web).
   * It then returns either the current position of the user or the default position if the user did not agree or geolocation is not supported.
   * @returns the current position of the user the default position
   */
  private async getCurrentPosition(): Promise<CapacitorPosition> {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform()) {
      const { Geolocation } = await import('@capacitor/geolocation');
      const permissionStatus = await Geolocation.requestPermissions();
      if (permissionStatus.location !== 'granted') {
        throw new Error('Location permission denied');
      }
      return await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 0
      });
    } else {
      if (!navigator.geolocation) {
        throw new Error('Geolocation not supported in this browser');
      }
      // Check permission status before requesting
      try {
        const permissionStatus = await navigator.permissions.query({ name: 'geolocation' });
        if (permissionStatus.state === 'denied') {
          throw new Error('User denied Geolocation');
        }
        debugMessage('MapSectionComponent.getCurrentPosition: geolocation accepted.');
      } catch (error) {
        console.warn('MapSectionComponent: Permission query not supported or failed:', error);
      }
      return await new Promise<CapacitorPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0
        });
      });
    }
  }

/**
   * Retrieves the default position from the locations collection based on tenantId.
   * @returns A default position with latitude, longitude, and zoom.
   */
  private async getDefaultPosition(): Promise<{ coords: { latitude: number; longitude: number }; zoom: number }> {
    try {
      const tenantId = this.appStore.tenantId();
      const location = await firstValueFrom(this.firestoreService.readModel<LocationModel>(LocationCollection, tenantId));      
      if (location) {
        return {
          coords: { latitude: location.latitude, longitude: location.longitude },
          zoom: 15
        };
      }
    } catch (error) {
      console.error('MapSectionComponent: Failed to fetch default position:', error);
    }
    
    // Fallback to a hardcoded default if Firestore query fails
    return {
      coords: { latitude: 0, longitude: 0 },
      zoom: 15
    };
  }

  /**
   * Draws the pins of the map: the locations are read one by one (as the club's location is), so a reader needs no list right; one
   * that is gone or not readable shows no pin. A newer run (changed pins) supersedes an older one that is still reading.
   */
  private async renderPins(keys: string[]): Promise<void> {
    const run = ++this.pinRun;
    const locations = await Promise.all(keys.map((key) => firstValueFrom(
      this.firestoreService.readModel<LocationModel>(LocationCollection, key).pipe(catchError(() => of(undefined))),
    )));
    if (run !== this.pinRun) return;
    const pins: MapPin[] = mapPinsOf(this.mapConfig(), locations.filter((l): l is LocationModel => !!l));
    this.offlinePins.set(pins);
    if (!this.map) return;
    try {
      if (this.markerIds.length > 0) await this.map.removeMarkers(this.markerIds);
      this.markerIds = pins.length > 0
        ? await this.map.addMarkers(pins.map((pin) => ({ coordinate: { lat: pin.lat, lng: pin.lng }, title: pin.title, snippet: pin.snippet })))
        : [];
    } catch (error) {
      console.error('MapSectionComponent.renderPins: failed to draw the pins', error);
    }
  }

  public async addMarker(lat: number, lng: number): Promise<string> {
    if (!isBrowser(this.platformId) || !this.map) {
      return '';
    }
    return await this.map.addMarker({
      coordinate: { lat, lng },
      title: 'Marker Title',
      snippet: 'The best place on earth!'
    });
  }
}