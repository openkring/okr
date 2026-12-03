import { Component, inject, input } from '@angular/core';
import { IonAccordion, IonItem, IonLabel, IonList } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ReservationModel } from '@okr/shared-models';
import { PrettyDatePipe } from '@okr/shared-pipes';

import { isOpenLock, RESERVATION_I18N_KEYS, ReservationI18n } from '@okr/relationship-reservation-util';

/**
 * Schadens-Log of one boat in the resource modal: one row per damage report or lock, with the
 * columns «von – bis» and «Grund» of the Schadensliste. The caller passes the boat's damages
 * (getResourceDamages) and shows the accordion only when there are any.
 */
@Component({
  selector: 'okr-damages-accordion',
  standalone: true,
  imports: [PrettyDatePipe, IonAccordion, IonItem, IonLabel, IonList],
  template: `
  <ion-accordion toggle-icon-slot="start" value="damages">
    <ion-item slot="header" [color]="color()">
      <ion-label>{{ i18n.damage_log() }}</ion-label>
    </ion-item>
    <div slot="content">
      <ion-list lines="inset">
        @for(damage of damages(); track damage.okey) {
          <ion-item class="ion-text-wrap">
            <ion-label>
              {{ damage.startDate | prettyDate }}
              @if(isOpenLock(damage)) { – {{ i18n.damage_open() }} }
              @else if(damage.endDate && damage.endDate !== damage.startDate) { – {{ damage.endDate | prettyDate }} }
            </ion-label>
            <ion-label>{{ damage.description }}</ion-label>
          </ion-item>
        }
      </ion-list>
    </div>
  </ion-accordion>
  `,
})
export class DamagesAccordion {
  protected readonly i18n = inject(I18nService).translateAll(RESERVATION_I18N_KEYS) as ReservationI18n;

  // inputs
  public damages = input.required<ReservationModel[]>();
  public color = input('primary');

  protected isOpenLock(damage: ReservationModel): boolean {
    return isOpenLock(damage);
  }
}
