import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { DiaryAutomation } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, ErrorNote, TimeInput, TimeInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';

import { DiaryI18n, diaryAutomationValidations } from '@okr/content-diary-util';

/** What the diary fills in by itself: the entry of the day, and the place in the morning and in the evening (spec 1.245). */
@Component({
  selector: 'okr-diary-automation-form',
  standalone: true,
  imports: [Checkbox, TimeInput, ErrorNote, IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonNote],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    ion-note { display: block; padding: 8px 16px; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="createEntryI18n()" [checked]="createEntry()" [toggle]="true" [showHelper]="true"
                    (checkedChange)="onFieldChange('createEntry', $event)" [readOnly]="false" />
                  <okr-error-note [errors]="createEntryErrors()" />
                </ion-col>
                @if (createEntry()) {
                  <ion-col size="12" size-md="6">
                    <okr-time-input [i18n]="entryTimeI18n()" [value]="entryTime()"
                      (valueChange)="onFieldChange('entryTime', $event)" [readOnly]="false" [locale]="locale()" />
                    <okr-error-note [errors]="entryTimeErrors()" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="addLocationI18n()" [checked]="addLocation()" [toggle]="true" [showHelper]="true"
                    (checkedChange)="onFieldChange('addLocation', $event)" [readOnly]="false" />
                </ion-col>
                @if (addLocation()) {
                  <ion-col size="12" size-md="6">
                    <okr-time-input [i18n]="morningTimeI18n()" [value]="morningTime()"
                      (valueChange)="onFieldChange('morningTime', $event)" [readOnly]="false" [locale]="locale()" />
                    <okr-error-note [errors]="morningTimeErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-time-input [i18n]="eveningTimeI18n()" [value]="eveningTime()"
                      (valueChange)="onFieldChange('eveningTime', $event)" [readOnly]="false" [locale]="locale()" />
                    <okr-error-note [errors]="eveningTimeErrors()" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
        <ion-note>{{ i18n().automation_timezone() }} {{ formData().timezone }}</ion-note>
      </form>
    }
  `,
})
export class DiaryAutomationForm {
  // inputs
  public readonly i18n = input.required<DiaryI18n>();
  public formData = model.required<DiaryAutomation>();
  public readonly locale = input.required<string>();
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly automationForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, diaryAutomationValidations as any));
  private readonly validationResult = vestErrors(this.automationForm);
  protected readonly createEntryErrors = computed(() => this.validationResult().getErrors('createEntry'));
  protected readonly entryTimeErrors = computed(() => this.validationResult().getErrors('entryTime'));
  protected readonly morningTimeErrors = computed(() => this.validationResult().getErrors('morningTime'));
  protected readonly eveningTimeErrors = computed(() => this.validationResult().getErrors('eveningTime'));

  constructor() {
    effect(() => this.valid.emit(this.automationForm().valid()));
  }

  protected readonly createEntry = computed(() => this.formData().createEntry);
  protected readonly entryTime = computed(() => this.formData().entryTime);
  protected readonly addLocation = computed(() => this.formData().addLocation);
  protected readonly morningTime = computed(() => this.formData().morningTime);
  protected readonly eveningTime = computed(() => this.formData().eveningTime);

  protected readonly createEntryI18n = computed(() => ({
    name: 'createEntry', label: this.i18n().automation_entry_label(), helper: this.i18n().automation_entry_helper(),
  } as CheckboxI18n));
  protected readonly entryTimeI18n = computed(() => this.timeI18n('entryTime', this.i18n().automation_entry_time()));
  protected readonly addLocationI18n = computed(() => ({
    name: 'addLocation', label: this.i18n().automation_location_label(), helper: this.i18n().automation_location_helper(),
  } as CheckboxI18n));
  protected readonly morningTimeI18n = computed(() => this.timeI18n('morningTime', this.i18n().automation_location_morning()));
  protected readonly eveningTimeI18n = computed(() => this.timeI18n('eveningTime', this.i18n().automation_location_evening()));

  private timeI18n(name: string, label: string): TimeInputI18n {
    return { name, label, placeholder: '06:00' };
  }

  protected onFieldChange<K extends keyof DiaryAutomation>(fieldName: K, value: DiaryAutomation[K]): void {
    if (this.formData()[fieldName] === value) return;
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: value }));
  }
}
