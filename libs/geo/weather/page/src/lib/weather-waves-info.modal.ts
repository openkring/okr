import { Component, computed, inject } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonContent } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { Header } from '@okr/shared-ui';
import { WEATHER_WAVES_INFO_I18N_KEYS } from '@okr/weather-util';

/**
 * The (i) of the weather page: what the wave height and the swell («Dünung») mean, how they
 * combine, with a worked example. Read-only, opened from the page toolbar.
 */
@Component({
  selector: 'okr-weather-waves-info-modal',
  standalone: true,
  imports: [Header, IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    /* the texts separate paragraphs with a line break */
    ion-card-content { white-space: pre-line; font-size: 14px; line-height: 1.5; }
    ion-card-title { font-size: 17px; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.info_title() }" [isModal]="true" />
    <ion-content>
      @for (card of cards(); track $index) {
        <ion-card>
          <ion-card-header><ion-card-title>{{ card.title }}</ion-card-title></ion-card-header>
          <ion-card-content>{{ card.text }}</ion-card-content>
        </ion-card>
      }
    </ion-content>
  `,
})
export class WeatherWavesInfoModal {
  protected readonly i18n = inject(I18nService).translateAll(WEATHER_WAVES_INFO_I18N_KEYS);

  protected readonly cards = computed(() => [
    { title: this.i18n.info_waves_title(), text: this.i18n.info_waves_text() },
    { title: this.i18n.info_wind_title(), text: this.i18n.info_wind_text() },
    { title: this.i18n.info_swell_title(), text: this.i18n.info_swell_text() },
    { title: this.i18n.info_example_title(), text: this.i18n.info_example_text() },
    { title: this.i18n.info_read_title(), text: this.i18n.info_read_text() },
    { title: this.i18n.info_height_title(), text: this.i18n.info_height_text() },
  ]);
}
