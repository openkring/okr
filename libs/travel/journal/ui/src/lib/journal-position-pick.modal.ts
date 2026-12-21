import { AfterViewInit, Component, computed, ElementRef, inject, input, OnDestroy, signal, viewChild } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';
import type * as MapLibre from 'maplibre-gl';

import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { JournalI18n, JournalTileSource, PlanPosition, tappedPosition } from '@okr/travel-journal-util';

import { addMapLibreStylesheet, loadMapLibre, rasterStyle } from './journal-maplibre';

/** Zoom when the stop already has a position: a region, so a wrong hit nearby can be corrected with one tap. */
const STOP_ZOOM = 7;

/**
 * «Position auf der Karte wählen» (1.234): a picker for one planned stop or footprint. Tap (or drag the marker) to set the point;
 * the bar «Übernehmen» dismisses with the {@link PlanPosition} and role 'confirm'. The other stops of the plan are
 * drawn as small rings for orientation. It changes no stored record itself: the plan form takes the position over.
 */
@Component({
  selector: 'okr-journal-position-pick-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, IonContent],
  styles: [`
    .map { position: absolute; inset: 0; cursor: crosshair; }
    .hint {
      position: absolute; left: 8px; right: 8px; top: 8px; z-index: 1; margin: 0; padding: 6px 10px; border-radius: 6px;
      background: rgba(0, 0, 0, 0.6); color: #fff; font-size: 0.875rem; pointer-events: none;
    }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (picked()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [showCancel]="changed()" (cancelClicked)="reset()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <p class="hint" role="status">{{ hint() || i18n().plan_pick_hint() }}</p>
      <div #map class="map"></div>
    </ion-content>
  `,
})
export class JournalPositionPickModal implements AfterViewInit, OnDestroy {
  private readonly modalController = inject(ModalController);

  public readonly i18n = input.required<JournalI18n>();
  /** the raster tiles to draw (the journal's chosen base layer) */
  public readonly tiles = input.required<JournalTileSource[]>();
  /** the stop's current position; undefined for a stop added without the search */
  public readonly position = input<PlanPosition | undefined>(undefined);
  public readonly placeName = input('');
  /** the line over the map; '' = the plan stop's («wo der Halt liegt») */
  public readonly hint = input('');
  /** the other stops of the plan (or footprints), for orientation */
  public readonly others = input<PlanPosition[]>([]);

  private readonly mapRef = viewChild.required<ElementRef<HTMLElement>>('map');
  protected readonly picked = signal<PlanPosition | undefined>(undefined);
  protected readonly changed = signal(false);

  protected readonly title = computed(() => {
    const name = this.placeName().trim();
    return name ? `${this.i18n().plan_pick_title()} · ${name}` : this.i18n().plan_pick_title();
  });
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n().cancel(),
    save: this.i18n().plan_pick_apply(),
  } as ChangeConfirmationI18n));

  private map?: MapLibre.Map;
  private marker?: MapLibre.Marker;
  private destroyed = false;

  public ngAfterViewInit(): void {
    this.picked.set(this.position());
    void this.start();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.map?.remove();
  }

  protected async save(): Promise<void> {
    const position = this.picked();
    if (position) await dismissOverlay(this.modalController, position, 'confirm');
  }

  /** Back to the stop's position as it was. */
  protected reset(): void {
    const position = this.position();
    this.picked.set(position);
    this.changed.set(false);
    if (position) this.marker?.setLngLat([position.lng, position.lat]);
    else { this.marker?.remove(); this.marker = undefined; }
  }

  private async start(): Promise<void> {
    addMapLibreStylesheet();
    const lib = await loadMapLibre();
    if (this.destroyed) return;
    const position = this.position();
    const map = new lib.Map({
      container: this.mapRef().nativeElement, attributionControl: { compact: true },
      style: rasterStyle(this.tiles(), '#163a5f'),
      center: position ? [position.lng, position.lat] : [0, 0], zoom: position ? STOP_ZOOM : 1,
      dragRotate: false, pitchWithRotate: false,
    });
    this.map = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new lib.NavigationControl({ showCompass: false }), 'bottom-right');
    // the modal animates in: the container has its final size only after that
    setTimeout(() => map.resize(), 350);

    for (const o of this.others()) {
      const el = document.createElement('div');
      el.style.cssText = 'width:10px;height:10px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 2px #000;';
      new lib.Marker({ element: el }).setLngLat([o.lng, o.lat]).addTo(map);
    }
    if (!position && this.others().length > 0) {
      const bounds = new lib.LngLatBounds();
      for (const o of this.others()) bounds.extend([o.lng, o.lat]);
      map.fitBounds(bounds, { padding: 60, maxZoom: STOP_ZOOM, duration: 0 });
    }

    if (position) this.addMarker(lib, map, position);
    map.on('click', (e) => this.place(lib, map, tappedPosition(e.lngLat.lat, e.lngLat.lng)));
  }

  /** A tap or a drag sets the point; the first one on a stop without a position adds the marker. */
  private place(lib: typeof MapLibre, map: MapLibre.Map, p: PlanPosition): void {
    this.picked.set(p);
    this.changed.set(true);
    if (this.marker) this.marker.setLngLat([p.lng, p.lat]);
    else this.addMarker(lib, map, p);
  }

  private addMarker(lib: typeof MapLibre, map: MapLibre.Map, p: PlanPosition): void {
    const marker = new lib.Marker({ color: '#ff7a3d', draggable: true }).setLngLat([p.lng, p.lat]).addTo(map);
    marker.on('dragend', () => {
      const at = marker.getLngLat();
      this.place(lib, map, tappedPosition(at.lat, at.lng));
    });
    this.marker = marker;
  }
}
