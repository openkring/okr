import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { AlarmEntry, AlarmFormModel, CLOCK_I18N_KEYS, ClockI18n, newAlarmFormModel } from '@okr/instruments-clock-util';

import { AlarmForm } from './alarm.form';

/**
 * New or edited Wecker. Dismisses with the `AlarmFormModel` and role 'confirm'; the store saves it.
 * A new alarm opens prefilled with a valid time, so the bar shows from the start.
 */
@Component({
  selector: 'okr-alarm-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, AlarmForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [showCancel]="formDirty()"
        (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as data) {
        <okr-alarm-form
          [formData]="data"
          (formDataChange)="formData.set($event)"
          [i18n]="i18n"
          [locale]="locale()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class AlarmEditModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal
  protected readonly i18n = inject(I18nService).translateAll(CLOCK_I18N_KEYS) as ClockI18n;

  /** the alarm to edit; undefined for a new one */
  public readonly alarm = input<AlarmEntry | undefined>();
  public readonly locale = input('de-ch');

  protected readonly title = computed(() => (this.alarm() ? this.i18n.alarm_edit() : this.i18n.alarm_new()));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<AlarmFormModel>(() => newAlarmFormModel(this.alarm()));
  protected showForm = signal(true);

  /** an existing alarm needs a change; a new one is already a valid choice */
  protected showConfirmation = computed(() => this.formValid() && (this.formDirty() || !this.alarm()));
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.alarm_save(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newAlarmFormModel(this.alarm()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }
}
