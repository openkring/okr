import { Component, computed, inject, input } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel } from '@okr/shared-models';
import { Header } from '@okr/shared-ui';
import { getAvatarName, prettyFormatDate } from '@okr/shared-util-core';

import { ABSENCE_I18N_KEYS } from '@okr/relationship-absence-util';

/** From, to and reason of an absence, read-only. Opened with `showAbsenceDetails`, which loads it on demand, so it is not in the barrel. */
@Component({
  selector: 'okr-absence-details-modal',
  standalone: true,
  imports: [Header, IonContent, IonItem, IonLabel, IonList],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content>
      <ion-list lines="none">
        <ion-item>
          <ion-label><p>{{ i18n.from() }}</p>{{ from() }}</ion-label>
        </ion-item>
        <ion-item>
          <ion-label><p>{{ i18n.to() }}</p>{{ to() }}</ion-label>
        </ion-item>
        <ion-item>
          <ion-label class="ion-text-wrap"><p>{{ i18n.reason() }}</p>{{ absence().reason }}</ion-label>
        </ion-item>
      </ion-list>
    </ion-content>
  `,
})
export class AbsenceDetailsModal {
  protected readonly i18n = inject(I18nService).translateAll({
    details_title: ABSENCE_I18N_KEYS.details_title,
    from: ABSENCE_I18N_KEYS.from,
    to: ABSENCE_I18N_KEYS.to,
    reason: ABSENCE_I18N_KEYS.reason,
  });

  public readonly absence = input.required<AbsenceModel>();

  protected readonly title = computed(() => getAvatarName(this.absence().person) || this.i18n.details_title());
  protected readonly from = computed(() => prettyFormatDate(this.absence().fromDate));
  protected readonly to = computed(() => prettyFormatDate(this.absence().toDate));
}
