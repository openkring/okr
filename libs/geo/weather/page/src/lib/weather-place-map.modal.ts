import { Component, computed, inject, input, signal } from '@angular/core';
import { IonButton, IonContent, IonIcon, IonNote, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { GeoCoordinates, Header, LeafletMap, MapMarker } from '@okr/shared-ui';
import { formatCoordinates } from '@okr/location-util';
import { WEATHER_PAGE_I18N_KEYS } from '@okr/weather-util';

/**
 * Picker for «Orte ändern»: a tap on the map sets the pin, the pin can be dragged, «Übernehmen»
 * returns the coordinates (role `confirm`). OpenStreetMap tiles, so a place abroad works too.
 */
@Component({
  selector: 'okr-weather-place-map-modal',
  standalone: true,
  imports: [SvgIconPipe, Header, LeafletMap, IonContent, IonButton, IonIcon, IonNote],
  styles: [`
    .wrap { display: flex; flex-direction: column; height: 100%; }
    okr-leaflet-map { flex: 1; min-height: 300px; }
    .bar { display: flex; align-items: center; gap: 8px; padding: 8px 16px; }
    .bar ion-note { flex: 1; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.map_title() }" [isModal]="true" />
    <ion-content [scrollY]="false">
      <div class="wrap">
        <okr-leaflet-map [markers]="markers()" [draggable]="true" tiles="osm" [layerSwitch]="false"
          [emptyView]="start()" [zoom]="12" (mapClick)="point.set($event)" (pinMove)="point.set($event)" />
        <div class="bar">
          <ion-note>{{ label() }}</ion-note>
          <ion-button [disabled]="!point()" (click)="apply()">
            <ion-icon slot="start" src="{{ 'checkmark' | svgIcon }}" />{{ i18n.map_apply() }}
          </ion-button>
        </div>
      </div>
    </ion-content>
  `,
})
export class WeatherPlaceMapModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nService = inject(I18nService);

  /** Where the map opens. */
  public readonly start = input<GeoCoordinates & { zoom: number }>({ lat: 46.8, lng: 8.23, zoom: 7 });

  protected readonly i18n = this.i18nService.translateAll(WEATHER_PAGE_I18N_KEYS);
  protected readonly point = signal<GeoCoordinates | undefined>(undefined);
  protected readonly markers = computed<MapMarker[]>(() => {
    const p = this.point();
    return p ? [{ lat: p.lat, lng: p.lng }] : [];
  });
  protected readonly label = computed(() => {
    const p = this.point();
    return p ? formatCoordinates(p.lat, p.lng) : this.i18n.map_hint();
  });

  protected async apply(): Promise<void> {
    const p = this.point();
    if (!p) return;
    await this.modalController.dismiss({ latitude: p.lat, longitude: p.lng }, 'confirm');
  }
}
