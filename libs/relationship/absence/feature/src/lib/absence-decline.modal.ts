import { Component, computed, inject, input } from '@angular/core';
import { IonButton, IonContent, IonItem, IonLabel, IonList, IonListHeader, IonNote, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

import { ABSENCE_I18N_KEYS, AbsenceI18n, declineDateText, DeclinePlan } from '@okr/relationship-absence-util';

/** What the preview answers; undefined when it was closed. */
export type AbsenceDeclineChoice = 'decline' | 'saveOnly';

/** Shows which events saving the absence would decline, and lets the person choose. Writes nothing itself. */
@Component({
  selector: 'okr-absence-decline-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, IonButton, IonContent, IonItem, IonLabel, IonList, IonListHeader, IonNote],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (hasOpen()) {
      <okr-change-confirmation [i18n]="confirmationI18n()" [showCancel]="false" (saveClicked)="choose('decline')" />
    }
    <ion-content>
      @for (group of groups(); track group.key) {
        <ion-list>
          <ion-list-header><ion-label>{{ group.label }}</ion-label></ion-list-header>
          @if (group.hint) {
            <ion-item lines="none"><ion-note class="ion-text-wrap">{{ group.hint }}</ion-note></ion-item>
          }
          @for (row of group.rows; track row.okey) {
            <ion-item>
              <ion-label class="ion-text-wrap">{{ row.name }}<p>{{ row.date }}</p></ion-label>
            </ion-item>
          }
        </ion-list>
      }
      <ion-button expand="block" fill="clear" class="ion-margin" (click)="choose('saveOnly')">{{ i18n.preview_save_only() }}</ion-button>
    </ion-content>
  `,
})
export class AbsenceDeclineModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(ABSENCE_I18N_KEYS) as AbsenceI18n;

  public readonly plan = input.required<DeclinePlan>();

  /** without open events there is nothing to decline */
  protected readonly hasOpen = computed(() => this.plan().open.length > 0);
  protected readonly title = computed(() => {
    const count = this.plan().open.length;
    if (count === 0) return this.i18n.preview_title_none();
    return count === 1 ? this.i18n.preview_title_one() : fill(this.i18n.preview_title(), { count });
  });
  protected readonly confirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.preview_decline() } as ChangeConfirmationI18n));

  /** the groups that have events */
  protected readonly groups = computed(() => [
    { key: 'open', label: this.i18n.preview_open(), hint: '', items: this.plan().open },
    { key: 'locked', label: this.i18n.preview_locked(), hint: '', items: this.plan().locked },
    { key: 'organising', label: this.i18n.preview_organising(), hint: this.i18n.preview_organising_hint(), items: this.plan().organising },
  ].filter((group) => group.items.length > 0).map(({ items, ...group }) => ({
    ...group,
    rows: items.map(({ event }) => ({ okey: event.okey, name: event.name, date: declineDateText(event) })),
  })));

  protected async choose(choice: AbsenceDeclineChoice): Promise<void> {
    await dismissOverlay(this.modalController, choice, 'confirm');
  }
}
