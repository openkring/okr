import { Component, computed, inject, input } from '@angular/core';
import { IonNote } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel } from '@okr/shared-models';

import { ABSENCE_I18N_KEYS, fillAbsenceText } from '@okr/relationship-absence-util';

/** One line saying that a person is away; renders nothing without an absence. */
@Component({
  selector: 'okr-absence-hint',
  standalone: true,
  imports: [IonNote],
  styles: [`ion-note { display: block; padding: 4px 16px; font-size: 14px; color: var(--ion-text-color); }`],
  template: `
    @if (hint(); as hint) {
      <ion-note>{{ hint }}</ion-note>
    }
  `,
})
export class AbsenceHint {
  private readonly i18n = inject(I18nService).translateAll({
    until: ABSENCE_I18N_KEYS.hint_until,
    period: ABSENCE_I18N_KEYS.hint_period,
  });

  public readonly absence = input<AbsenceModel | undefined>();
  /** 'until' for somebody who is away today, 'period' for an absence that may still lie ahead */
  public readonly text = input<'until' | 'period'>('until');

  protected readonly hint = computed(() => {
    const absence = this.absence();
    return absence ? fillAbsenceText(this.i18n[this.text()](), absence) : '';
  });
}
