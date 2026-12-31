import { Component, computed, inject, input } from '@angular/core';
import { IonIcon, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';

import { ABSENCE_I18N_KEYS, fillAbsenceText } from '@okr/relationship-absence-util';

/**
 * The visible part of `AbsenceIcon`, created only for somebody who is away.
 *
 * Neither a click nor Enter/Space reaches the row, chip or label around it. The padding makes a touch area of
 * 36px; the negative margin takes it back, so the row keeps its height. The colour is the one of the name, which
 * is readable on every row colour in light and dark mode.
 */
@Component({
  selector: 'okr-absence-icon-button',
  standalone: true,
  imports: [IonIcon, SvgIconPipe],
  styles: [`
    :host { display: inline-flex; flex: none; vertical-align: middle; }
    button {
      display: inline-flex; padding: 9px; margin: -9px -3px;
      border: 0; background: none; color: inherit; font-size: 18px; cursor: pointer;
    }
  `],
  template: `
    <button type="button" [attr.aria-label]="label()" (click)="showDetails($event)"
      (keydown.enter)="$event.stopPropagation()" (keydown.space)="$event.stopPropagation()">
      <ion-icon src="{{ 'vacation' | svgIcon }}" aria-hidden="true" />
    </button>
  `,
})
export class AbsenceIconButton {
  private readonly modalController = inject(ModalController);
  private readonly i18n = inject(I18nService).translateAll({ away_until: ABSENCE_I18N_KEYS.away_until });

  public readonly absence = input.required<AbsenceModel>();

  protected readonly label = computed(() => fillAbsenceText(this.i18n.away_until(), this.absence()));

  protected async showDetails(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    const { AbsenceDetailsModal } = await import('./absence-details.modal');
    const modal = await this.modalController.create({
      component: AbsenceDetailsModal,
      componentProps: { absence: this.absence() },
    });
    await modal.present();
  }
}
