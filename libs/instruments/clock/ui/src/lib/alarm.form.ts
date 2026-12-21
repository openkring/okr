import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { CheckboxGroup, CheckboxGroupI18n, ErrorNote, TextInput, TextInputI18n, TimeInput, TimeInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { ALARM_LABEL_LENGTH, ALARM_WEEKDAYS, AlarmFormModel, ClockI18n, alarmValidations } from '@okr/instruments-clock-util';

/** Time, label and repeat days of one Wecker. The parent modal saves it. */
@Component({
  selector: 'okr-alarm-form',
  standalone: true,
  imports: [TimeInput, TextInput, CheckboxGroup, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-time-input [i18n]="timeI18n()" [value]="time()" (valueChange)="onFieldChange('time', $event)"
                    [locale]="locale()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="timeErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="labelI18n()" [value]="label()" (valueChange)="onFieldChange('label', $event)"
                    [maxLength]="labelLength" [autofocus]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="labelErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox-group [i18n]="daysI18n()" [stringList]="weekdays" [labels]="dayLabels()"
                    [selectedStrings]="days()" (selectedStringsChange)="onFieldChange('days', $event)"
                    [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="daysErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class AlarmForm {
  // inputs
  public readonly i18n = input.required<ClockI18n>();
  public formData = model.required<AlarmFormModel>();
  public readonly locale = input('de-ch');
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly alarmForm = form(this.formData, (path) => validateVestTree(path, alarmValidations as any));
  private readonly validationResult = vestErrors(this.alarmForm);

  constructor() {
    effect(() => this.valid.emit(this.alarmForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly labelLength = ALARM_LABEL_LENGTH;
  /** ISO weekdays, Monday first — the values `getWeekday` uses */
  protected readonly weekdays = ALARM_WEEKDAYS.map(String);

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly time = computed(() => this.formData()?.time ?? '');
  protected readonly label = computed(() => this.formData()?.label ?? '');
  protected readonly days = computed(() => this.formData()?.days ?? []);

  protected readonly timeErrors = computed(() => this.validationResult().getErrors('time'));
  protected readonly labelErrors = computed(() => this.validationResult().getErrors('label'));
  protected readonly daysErrors = computed(() => this.validationResult().getErrors('days'));

  protected readonly timeI18n = computed(() => ({
    name: 'time', label: this.i18n().alarm_time(), placeholder: '07:00', helper: this.i18n().alarm_timeHelper(),
  } as TimeInputI18n));
  protected readonly labelI18n = computed(() => ({
    name: 'label', label: this.i18n().alarm_label(), placeholder: this.i18n().alarm_labelPlaceholder(), helper: '',
  } as TextInputI18n));
  protected readonly daysI18n = computed(() => ({
    name: 'days', label: this.i18n().alarm_days(), helper: this.i18n().alarm_daysHelper(),
  } as CheckboxGroupI18n));
  protected readonly dayLabels = computed(() => {
    const i = this.i18n();
    return [i.alarm_day_1(), i.alarm_day_2(), i.alarm_day_3(), i.alarm_day_4(), i.alarm_day_5(), i.alarm_day_6(), i.alarm_day_7()];
  });

  protected onFieldChange(fieldName: keyof AlarmFormModel, fieldValue: string | string[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
