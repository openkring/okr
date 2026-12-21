import { Component, computed, inject, input, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { Header, ImgDirective, RouteBaseLayer, RouteMap, RouteMarker, RouteOverlay } from '@okr/shared-ui';
import { convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';
import {
  formatLatLng, Iceberg, JOURNAL_I18N_KEYS, JournalI18n, trackMonthLabels, unwrapTrack, USNIC_ICEBERGS_ATTRIBUTION,
} from '@okr/travel-journal-util';

const viewDate = (d: string): string => (d ? convertDateFormatToString(d, DateFormat.StoreDate, DateFormat.ViewDate, false) : '');
const decimal = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 1 });

/**
 * One iceberg of the «Eisberge» layer (spec 2.122), opened from its marker on the journal map and the guest page:
 * first the data of the iceberg resource, then the USNIC picture, then a map with its whole track (a dot per report,
 * each month labelled `MM/YYYY`). Read-only — nothing to save.
 */
@Component({
  selector: 'okr-journal-iceberg-modal',
  standalone: true,
  imports: [Header, IonContent, ImgDirective, RouteMap],
  styles: [`
    .iceberg { max-width: 720px; margin: 0 auto; }
    dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0 0 16px; }
    dt { color: var(--ion-color-medium); }
    dd { margin: 0; font-variant-numeric: tabular-nums; }
    img.photo { width: 100%; height: auto; border-radius: 6px; background: var(--ion-color-light); }
    .no-photo { color: var(--ion-color-medium); }
    h3 { margin: 20px 0 4px; font-size: 1.05rem; }
    .hint { margin: 0 0 8px; color: var(--ion-color-medium); font-size: 0.9rem; }
    .map { height: 420px; border-radius: 6px; overflow: hidden; }
    .map okr-route-map { display: block; height: 100%; }
  `],
  template: `
    <okr-header [i18n]="{ title: iceberg().name }" [isModal]="true" />
    <ion-content class="ion-padding">
      <div class="iceberg">
        <dl>
          <dt>{{ i18n.iceberg_first_seen() }}</dt><dd>{{ firstSeen() }}</dd>
          <dt>{{ i18n.iceberg_last_update() }}</dt><dd>{{ lastUpdate() }}</dd>
          <dt>{{ i18n.iceberg_length() }}</dt><dd>{{ km(iceberg().lengthKm) }}</dd>
          <dt>{{ i18n.iceberg_width() }}</dt><dd>{{ km(iceberg().widthKm) }}</dd>
          <dt>{{ i18n.iceberg_area() }}</dt><dd>{{ km2(iceberg().areaKm2) }}</dd>
          <dt>{{ i18n.iceberg_position() }}</dt><dd>{{ position() }}</dd>
          <dt>{{ i18n.iceberg_source() }}</dt>
          <dd><a [href]="source.url" target="_blank" rel="noopener">{{ source.provider }}</a></dd>
        </dl>

        @if (photoUrl(); as url) {
          <img okrImg class="photo" [src]="url" [alt]="iceberg().name" />
        } @else {
          <p class="no-photo">{{ i18n.iceberg_no_photo() }}</p>
        }

        <h3>{{ i18n.iceberg_route() }}</h3>
        <p class="hint">{{ routeHint() }}</p>
        <div class="map">
          <okr-route-map [route]="route()" [overlays]="overlays()" (overlayToggled)="trackOn.set(!trackOn())" [baseLayers]="baseLayers()" />
        </div>
      </div>
    </ion-content>
  `,
})
export class JournalIcebergModal {
  public readonly iceberg = input.required<Iceberg>();
  /** The opener's base layers; Google layers are left out here (their copyright needs the opener's viewport). */
  public readonly layers = input<RouteBaseLayer[]>([]);

  // direct inject, no store: the journal page and the guest page open this modal
  protected readonly i18n = inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n;
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;
  protected readonly source = USNIC_ICEBERGS_ATTRIBUTION;

  protected readonly firstSeen = computed(() => viewDate(this.iceberg().firstSeenAt) || this.i18n.iceberg_unknown());
  protected readonly lastUpdate = computed(() => viewDate(this.iceberg().seenAt) || this.i18n.iceberg_unknown());
  protected readonly position = computed(() => formatLatLng(this.iceberg().lat, this.iceberg().lng));
  protected readonly photoUrl = computed(() => {
    const path = this.iceberg().imageUrl;
    return path ? `${this.imgixBaseUrl}/${path}?w=1200&auto=format` : '';
  });
  protected readonly baseLayers = computed(() => {
    const layers = this.layers();
    const own = layers.filter((l) => !l.googleType);
    return own.length > 0 ? own : layers;
  });

  /** The report dots with their month labels, switchable in the map's layer sheet (the line stays). */
  protected readonly trackOn = signal(true);
  private readonly track = computed(() => unwrapTrack(this.iceberg().positions));
  protected readonly route = computed<[number, number][]>(() => this.track().map((p) => [p.lat, p.lng]));
  protected readonly overlays = computed<RouteOverlay[]>(() => {
    const track = this.track();
    const months = trackMonthLabels(track);
    // a small dot per report, no tap; the first report of each month carries `MM/YYYY` at every zoom
    const markers: RouteMarker[] = track.map((p, i) => ({
      lat: p.lat, lng: p.lng, label: months.get(i) ?? '', showLabel: months.has(i), interactive: false,
    }));
    return [{ id: 'track', label: this.i18n.iceberg_route(), on: this.trackOn(), markers, attribution: this.source, labelsAlways: true }];
  });
  protected readonly routeHint = computed(() => fill(this.i18n.iceberg_route_hint(), {
    count: String(this.iceberg().positions.length), date: this.firstSeen(),
  }));

  protected km(value: number): string {
    return value > 0 ? `${decimal.format(value)} km` : this.i18n.iceberg_unknown();
  }

  protected km2(value: number): string {
    return value > 0 ? `${decimal.format(value)} km²` : this.i18n.iceberg_unknown();
  }
}

/** Opens the iceberg's modal; `layers` are the opener's base layers for the track map. */
export async function openJournalIceberg(modalController: ModalController, iceberg: Iceberg, layers: RouteBaseLayer[]): Promise<void> {
  const modal = await modalController.create({ component: JournalIcebergModal, componentProps: { iceberg, layers } });
  await modal.present();
}
