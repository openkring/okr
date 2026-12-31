import { Component, computed, inject, input } from '@angular/core';
import { IonIcon, IonNote } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';

import { ABSENCE_I18N_KEYS, fillAbsenceText } from '@okr/relationship-absence-util';

/** One line with icon saying that a person is away; renders nothing without an absence. The icon takes the text colour. */
@Component({
  selector: 'okr-absence-hint',
  standalone: true,
  imports: [IonIcon, IonNote, SvgIconPipe],
  styles: [`
    ion-note { display: flex; align-items: center; gap: 8px; padding: 4px 16px; font-size: 14px; color: var(--ion-text-color); }
    ion-icon { flex: none; font-size: 18px; }
  `],
  template: `
    @if (hint(); as hint) {
      <ion-note>
        <ion-icon src="{{ 'vacation' | svgIcon }}" aria-hidden="true" />
        <span>{{ hint }}</span>
      </ion-note>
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
