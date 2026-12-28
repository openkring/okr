import { Component, computed, inject, input, linkedSignal } from '@angular/core';
import { IonCheckbox, IonContent, IonItem, IonList, IonNote, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { JOURNAL_I18N_KEYS, JournalI18n, NoticeGuest } from '@okr/travel-journal-util';

/**
 * Which guests get the notice: one checkbox per guest and one for all of them on top. The confirmation bar shows once the
 * choice differs from `selected` and holds at least one guest; dismisses with the chosen person keys and role 'confirm'.
 */
@Component({
  selector: 'okr-notice-guests-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, IonContent, IonList, IonItem, IonCheckbox, IonNote],
  styles: [`
    .all { font-weight: 600; }
    .hint { display: block; padding: 12px 16px; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.notice_guests_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="reset()" (saveClicked)="save()" />
    }
    <ion-content>
      <ion-list lines="none">
        <ion-item lines="full">
          <ion-checkbox class="all" labelPlacement="end" justify="start" [checked]="allChecked()" [indeterminate]="someChecked()"
            (ionChange)="toggleAll($event.detail.checked)">{{ i18n.notice_guests_all() }}</ion-checkbox>
        </ion-item>
        @for (guest of guests(); track guest.personKey) {
          <ion-item>
            <ion-checkbox labelPlacement="end" justify="start" [checked]="checked().has(guest.personKey)"
              (ionChange)="toggle(guest.personKey, $event.detail.checked)">{{ guest.name }}</ion-checkbox>
          </ion-item>
        }
      </ion-list>
      @if (checked().size === 0) { <ion-note class="hint">{{ i18n.notice_guests_none() }}</ion-note> }
    </ion-content>
  `,
})
export class NoticeGuestsModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n;

  public readonly guests = input.required<NoticeGuest[]>();
  /** The person keys chosen so far. */
  public readonly selected = input.required<string[]>();

  protected readonly checked = linkedSignal<ReadonlySet<string>>(() => new Set(this.selected()));
  protected readonly allChecked = computed(() => this.checked().size === this.guests().length);
  protected readonly someChecked = computed(() => this.checked().size > 0 && !this.allChecked());
  protected readonly showConfirmation = computed(() => {
    const checked = this.checked();
    const selected = this.selected();
    return checked.size > 0 && (checked.size !== selected.length || selected.some((k) => !checked.has(k)));
  });
  protected readonly changeConfirmationI18n = computed<ChangeConfirmationI18n>(() => ({ cancel: this.i18n.cancel(), save: this.i18n.notice_guests_apply() }));

  protected toggle(personKey: string, on: boolean): void {
    this.checked.update((keys) => {
      const next = new Set(keys);
      if (on) next.add(personKey);
      else next.delete(personKey);
      return next;
    });
  }

  protected toggleAll(on: boolean): void {
    this.checked.set(new Set(on ? this.guests().map((g) => g.personKey) : []));
  }

  protected reset(): void {
    this.checked.set(new Set(this.selected()));
  }

  protected async save(): Promise<void> {
    const checked = this.checked();
    await dismissOverlay(this.modalController, this.guests().map((g) => g.personKey).filter((k) => checked.has(k)), 'confirm');
  }
}
