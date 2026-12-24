import { Component, ElementRef, OnDestroy, computed, effect, inject, input, linkedSignal } from '@angular/core';
import { IonAvatar, IonContent, IonIcon, IonItem, IonLabel, IonList, IonNote, IonSegment, IonSegmentButton, IonToolbar, ModalController, ToastController } from '@ionic/angular';
import type * as L from 'leaflet';
import { firstValueFrom } from 'rxjs';

import { EmptyList, Header, ImgDirective, loadLeaflet, Spinner } from '@okr/shared-ui';
import { LocationModel, UserModel } from '@okr/shared-models';
import { copyToClipboardWithConfirmation, dismissOverlay, getCurrentPosition, showToast } from '@okr/shared-util-angular';

import { SvgIconPipe, getSvgIconUrl } from '@okr/shared-pipes';
import { AvatarPipe } from '@okr/avatar-ui';
import { PlaceIndexEntry } from '@okr/location-util';

import { FIT_PADDING, MAX_FIT_ZOOM, LocationSelectStore } from './location-select.store';

export type LocationSelectResult =
  | { kind: 'predefined'; location: LocationModel }
  | { kind: 'custom'; label: string }
  | { kind: 'current'; latitude: number; longitude: number };

@Component({
  selector: 'okr-location-select-modal',
  standalone: true,
  imports: [
    Header, Spinner, ImgDirective,
    EmptyList, SvgIconPipe, AvatarPipe,
    IonContent, IonItem, IonLabel, IonList, IonIcon, IonNote, IonAvatar,
    IonSegment, IonSegmentButton, IonToolbar
  ],
  providers: [LocationSelectStore],
  styles: [`
    .item { padding: 0px; min-height: 40px; }
    /* fixed width so the location names line up in a column */
    .distance { width: 56px; text-align: right; margin-inline-end: 12px; font-variant-numeric: tabular-nums; }
    ion-list { padding: 0px; }
    ion-avatar { width: 32px; height: 32px; margin-inline: 12px; }
    #location-map { width: 100%; height: 100%; }
  `],
  template: `
    <okr-header
      [searchTerm]="searchTerm()"
      (searchTermChange)="onSearchTermChange($event)"
      [isSearchable]="true"
      [voice]="voice()"
      [i18n]="{ title: store.i18n.location_select() }"
      [isModal]="true"
    />
    @if(!isLoading() && store.showMap()) {
    <ion-toolbar color="light">
      <ion-segment [value]="store.viewMode()" (ionChange)="onSegmentChange($event)">
        <ion-segment-button value="list">
          <ion-label>{{ store.i18n.location_segment_list() }}</ion-label>
        </ion-segment-button>
        <ion-segment-button value="map">
          <ion-label>{{ store.i18n.location_segment_map() }}</ion-label>
        </ion-segment-button>
      </ion-segment>
    </ion-toolbar>
    }
    <ion-content [scrollY]="store.viewMode() !== 'map'">
      @if(isLoading()) {
        <okr-spinner />
      } @else {
        @if(store.viewMode() === 'list') {
          @if(allowCurrent()) {
            <ion-list lines="none">
              <ion-item class="item" color="light" (click)="selectCurrent()">
                <ion-icon src="{{ 'location' | svgIcon }}" slot="start" />
                <ion-label>{{ store.i18n.location_current() }}</ion-label>
              </ion-item>
            </ion-list>
          }
          @if(store.showCustomEntry()) {
            <ion-list lines="none">
              <ion-item class="item" color="light" (click)="selectCustom()">
                <ion-icon src="{{ 'edit' | svgIcon }}" slot="start" />
                <ion-label>
                  <h3>„{{ store.customLabel() }}"</h3>
                  <p>{{ store.i18n.location_custom_use() }}</p>
                </ion-label>
              </ion-item>
            </ion-list>
          }
          @if(selectedLocationsCount() === 0 && sharedHits().length === 0 && !store.sharedHitsResource.isLoading() && !store.showCustomEntry()) {
            <okr-empty-list [message]="store.i18n.location_empty()" />
          } @else {
            @for(location of filteredLocations(); track $index) {
              <ion-list lines="none">
                <ion-item class="item" (click)="select(location)">
                  <!-- the distance is what a rower picks by; the location icons were all the same -->
                  <ion-note slot="start" class="distance">{{ location.distance }} km</ion-note>
                  <ion-label>{{location.name}}</ion-label>
                </ion-item>
              </ion-list>
            }
          }
          @if(sharedHits().length > 0) {
            <ion-list lines="none">
              <ion-item class="item" color="light"><ion-label><strong>{{ store.i18n.location_shared() }}</strong></ion-label></ion-item>
              @for(hit of sharedHits(); track hit.k) {
                <ion-item class="item" (click)="selectShared(hit)">
                  <ion-avatar slot="start">
                    <img okrImg src="{{ 'location.' + hit.k | avatar:'location' }}" alt="" />
                  </ion-avatar>
                  <ion-label>
                    <h3>{{ hit.n }}</h3>
                    <p>{{ hit.p }}</p>
                  </ion-label>
                </ion-item>
              }
            </ion-list>
          }
        } @else {
          @if(store.mappableLocations().length === 0) {
            <okr-empty-list [message]="store.i18n.location_empty()" />
          }
          <div id="location-map"></div>
        }
      }
    </ion-content>
  `
})
export class LocationSelectModal implements OnDestroy {
  protected readonly store = inject(LocationSelectStore);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly el = inject(ElementRef);

  // inputs
  public type = input.required<string>();
  public currentUser = input.required<UserModel>();
  public allowCustom = input<boolean>(false);
  /** The search term is spoken (Header.voice). */
  public voice = input<boolean>(false);
  /** Offers the device's position as a fixed first row. Only for callers that can store a position. */
  public allowCurrent = input<boolean>(false);
  public showMap = input<boolean>(false);
  public mapTag = input<string | undefined>(undefined);

  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected filteredLocations = computed(() => this.store.filteredLocations() ?? []);
  protected selectedLocationsCount = computed(() => this.filteredLocations().length);
  protected sharedHits = computed(() => this.store.sharedHits());
  protected isLoading = computed(() => this.store.isLoading());


  // Leaflet state (lazily initialized)
  private leafletModule?: typeof import('leaflet');
  private map?: L.Map;
  private markerLayer?: L.LayerGroup;
  private refitTimeout?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => this.store.setType(this.type()));
    effect(() => this.store.setCurrentUser(this.currentUser()));
    effect(() => this.store.setVoice(this.voice()));
    effect(() => this.store.setAllowCustom(this.allowCustom()));
    effect(() => this.store.setShowMap(this.showMap()));
    effect(() => this.store.setMapTag(this.mapTag()));

    // The list (and the list/map toolbar) renders only after the locations have loaded — slower than
    // the searchbar's own focus, and the caret was lost. Put it back once, unless the user is
    // already somewhere else.
    effect(() => {
      if (this.isLoading()) return;
      setTimeout(() => this.refocusSearch(), 0);
    });

    // Destroy/create Leaflet map on segment switches so the container is always fresh
    effect(() => {
      if (this.store.viewMode() === 'map') {
        setTimeout(() => this.activateMap(), 0);
      } else if (this.map) {
        this.map.remove();
        this.map = undefined;
        this.markerLayer = undefined;
      }
    });

    // Re-render markers on search changes (debounced), only when map is active
    effect(() => {
      void this.store.mappableLocations(); // reactive dependency
      if (this.map && this.store.viewMode() === 'map') {
        this.scheduleMarkerRerender();
      }
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.refitTimeout);
    this.map?.remove();
  }

  private refocusSearch(): void {
    if (this.voice()) return; // no keyboard while the user speaks
    const host = this.el.nativeElement as HTMLElement;
    const active = document.activeElement;
    // focus lost = on the body or on the modal itself; a field the user chose keeps it
    if (active && active !== document.body && active !== host.closest('ion-modal')) return;
    void (host.querySelector('ion-searchbar') as HTMLIonSearchbarElement | null)?.setFocus();
  }

  protected onSearchTermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected onSegmentChange(event: CustomEvent): void {
    this.store.setViewMode(event.detail.value as 'list' | 'map');
  }

  public select(location: LocationModel): Promise<boolean> {
    return dismissOverlay(this.modalController, { kind: 'predefined', location } satisfies LocationSelectResult, 'confirm');
  }

  /** One read by key, then the same result as a tenant pick. */
  protected async selectShared(hit: PlaceIndexEntry): Promise<void> {
    const location = await firstValueFrom(this.store.locationService.read(hit.k));
    if (!location) {
      await showToast(this.toastController, this.store.i18n.location_empty());
      return;
    }
    await this.select(location);
  }

  public selectCustom(): Promise<boolean> {
    return dismissOverlay(this.modalController, { kind: 'custom', label: this.store.customLabel() } satisfies LocationSelectResult, 'confirm');
  }

  /** Runs inside the tap, so that the browser's permission prompt is allowed to appear. */
  protected async selectCurrent(): Promise<void> {
    try {
      const { latitude, longitude } = await getCurrentPosition();
      await dismissOverlay(this.modalController, { kind: 'current', latitude, longitude } satisfies LocationSelectResult, 'confirm');
    } catch (err) {
      console.warn('LocationSelectModal.selectCurrent:', err);
      await showToast(this.toastController, this.store.i18n.location_current_error());
    }
  }

  // ─── Leaflet ───────────────────────────────────────────────────────────────

  private async ensureLeaflet(): Promise<typeof import('leaflet')> {
    if (!this.leafletModule) {
      // leaflet is CJS: the production (esbuild) chunk exposes it only as `default`,
      // while dev serve (vite prebundling) exposes named exports — unwrap to support both.
      const mod = await loadLeaflet();
      this.leafletModule = (mod as { default?: typeof import('leaflet') }).default ?? mod;
    }
    return this.leafletModule;
  }

  private injectPopupStyles(): void {
    if (document.getElementById('okr-location-popup-styles')) return;
    const style = document.createElement('style');
    style.id = 'okr-location-popup-styles';
    style.textContent = [
      /* tile layer — muted so markers stand out */
      '.leaflet-tile-pane { filter: grayscale(30%) brightness(1.08) saturate(0.6); opacity: 0.88; }',
      /* marker pin — colored circle with white icon */
      '.location-marker { background: transparent !important; border: none !important; }',
      '.location-marker-pin { width: 38px; height: 38px; background: var(--ion-color-primary, #3880ff); border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 3px 8px rgba(0,0,0,0.45); border: 2.5px solid #fff; }',
      '.location-marker-pin img { filter: brightness(0) invert(1); width: 20px; height: 20px; }',
      /* popup */
      '.location-popup { min-width: 180px; }',
      '.location-popup strong { display: block; margin-bottom: 4px; }',
      '.popup-w3w { display: flex; align-items: center; gap: 4px; font-family: monospace; font-size: 0.85em; margin-bottom: 6px; }',
      '.popup-copy-btn { background: none; border: none; cursor: pointer; font-size: 1em; padding: 2px 4px; }',
      '.popup-select-btn { width: 100%; padding: 6px; cursor: pointer; background: var(--ion-color-primary); color: #fff; border: none; border-radius: 4px; }',
    ].join('\n');
    document.head.appendChild(style);
  }

  private async activateMap(): Promise<void> {
    const L = await this.ensureLeaflet();
    const container = this.el.nativeElement.querySelector('#location-map') as HTMLElement | null;
    if (!container) return;

    if (!this.map) {
      this.injectPopupStyles();
      this.map = L.map(container);
      L.tileLayer(
        'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg',
        { maxZoom: 19, attribution: '© swisstopo' }
      ).addTo(this.map);
      this.markerLayer = L.layerGroup().addTo(this.map);
    } else {
      this.map.invalidateSize();
    }
    this.renderMarkers(L);
  }

  private renderMarkers(L: typeof import('leaflet')): void {
    if (!this.map || !this.markerLayer) return;
    this.markerLayer.clearLayers();

    const locations = this.store.mappableLocations();
    if (locations.length === 0) return;

    const latLngs: L.LatLngExpression[] = [];
    for (const location of locations) {
      const iconName = this.store.appStore.getCategoryItem('location_type', location.type)?.icon ?? 'location-outline';
      const svgUrl = getSvgIconUrl(this.store.appStore.env.services.imgixBaseUrl, iconName);
      const icon = L.divIcon({
        className: 'location-marker',
        html: `<div class="location-marker-pin"><img src="${svgUrl}" alt="" /></div>`,
        iconSize: [38, 38],
        iconAnchor: [19, 19],
        popupAnchor: [0, -22],
      });
      const marker = L.marker([location.latitude, location.longitude], { icon });
      marker.bindPopup(this.buildPopupEl(location));
      marker.addTo(this.markerLayer);
      latLngs.push([location.latitude, location.longitude]);
    }
    this.map.fitBounds(L.latLngBounds(latLngs), { padding: FIT_PADDING, maxZoom: MAX_FIT_ZOOM });
  }

  private buildPopupEl(location: LocationModel): HTMLElement {
    const root = document.createElement('div');
    root.className = 'location-popup';

    const name = document.createElement('strong');
    name.className = 'popup-name';
    name.textContent = location.name;
    root.appendChild(name);

    if (location.what3words) {
      const w3wDiv = document.createElement('div');
      w3wDiv.className = 'popup-w3w';
      const code = document.createElement('span');
      code.className = 'popup-w3w-code';
      code.textContent = `/// ${location.what3words}`;
      const copyBtn = document.createElement('button');
      copyBtn.className = 'popup-copy-btn';
      copyBtn.setAttribute('aria-label', this.store.i18n.location_map_copy_w3w());
      copyBtn.textContent = '⧉';
      copyBtn.addEventListener('click', () => this.copyW3w(location.what3words));
      w3wDiv.append(code, copyBtn);
      root.appendChild(w3wDiv);
    }

    const selectBtn = document.createElement('button');
    selectBtn.className = 'popup-select-btn';
    selectBtn.textContent = this.store.i18n.location_map_select();
    selectBtn.addEventListener('click', () => this.select(location));
    root.appendChild(selectBtn);

    return root;
  }

  private async copyW3w(w3w: string): Promise<void> {
    await copyToClipboardWithConfirmation(
      this.toastController,
      `///${w3w}`,
      this.store.i18n.location_map_copied()
    );
  }

  private scheduleMarkerRerender(): void {
    clearTimeout(this.refitTimeout);
    this.refitTimeout = setTimeout(async () => {
      const L = await this.ensureLeaflet();
      this.renderMarkers(L);
    }, 250);
  }
}
