import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { ABSENCE_REASON_LENGTH, DEFAULT_ABSENCE_REASON } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, DateInput, DateInputI18n, ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, fill } from '@okr/shared-util-core';

import { AbsenceFormModel, AbsenceI18n, absenceValidations } from '@okr/relationship-absence-util';

/**
 * An absence: first and last day, reason and, for one's own events, whether to decline them.
 *
 * The note about who sees the reason is not the field's helper: helpers disappear when the user switches off
 * «Hilfetexte anzeigen», and this one has to stay.
 */
@Component({
  selector: 'okr-absence-form',
  standalone: true,
  imports: [
    Checkbox, DateInput, ErrorNote, TextInput,
    IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonLabel, IonNote, IonRow,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                @if (personText(); as text) {
                  <ion-col size="12">
                    <ion-item lines="none"><ion-label class="ion-text-wrap">{{ text }}</ion-label></ion-item>
                  </ion-col>
                }
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="fromDateI18n()" [storeDate]="fromDate()"
                    (storeDateChange)="onFieldChange('fromDate', $event)" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="fromDateErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="toDateI18n()" [storeDate]="toDate()"
                    (storeDateChange)="onFieldChange('toDate', $event)" [minDate]="fromDate()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="toDateErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-text-input [i18n]="reasonI18n()" [value]="reason()"
                    (valueChange)="onFieldChange('reason', $event)" [maxLength]="reasonLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="reasonErrors()" />
                  <ion-item lines="none">
                    <ion-note class="ion-text-wrap">{{ i18n().reason_note() }}</ion-note>
                  </ion-item>
                </ion-col>
                @if (canDecline()) {
                  <ion-col size="12">
                    <okr-checkbox [i18n]="declineI18n()" [checked]="declineEvents()"
                      (checkedChange)="onFieldChange('declineEvents', $event)" [readOnly]="isReadOnly()" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class AbsenceForm {
  // inputs
  public readonly i18n = input.required<AbsenceI18n>();
  public formData = model.required<AbsenceFormModel>();
  /** a new absence must not end in the past */
  public readonly isNew = input.required<boolean>();
  /** StoreDate */
  public readonly today = input.required<string>();
  /** offers to decline the events of these days; only for one's own absence */
  public readonly canDecline = input.required<boolean>();
  /** who is away; '' for one's own absence */
  public readonly personName = input('');
  public readonly readOnly = input(true);
  public readonly showForm = input(true); // toggled by the parent to reset the form state on cancel

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  /** the cap the Vest suite enforces on the reason */
  protected readonly reasonLength = ABSENCE_REASON_LENGTH;

  // the suite needs isNew and today, which validateVestTree does not pass: a closure adds them
  private readonly suiteWithContext = (m: AbsenceFormModel) => absenceValidations(m, this.isNew(), this.today());
  protected readonly absenceForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));
  // the error notes read the same run back off the form — the suite runs once per change
  private readonly validationResult = vestErrors(this.absenceForm);
  protected readonly fromDateErrors = computed(() => this.validationResult().getErrors('fromDate'));
  protected readonly toDateErrors = computed(() => this.validationResult().getErrors('toDate'));
  protected readonly reasonErrors = computed(() => this.validationResult().getErrors('reason'));

  constructor() {
    effect(() => this.valid.emit(this.absenceForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected readonly personText = computed(() => {
    const name = this.personName();
    return name ? fill(this.i18n().for_person(), { name }) : '';
  });

  // fields
  protected readonly fromDate = computed(() => this.formData().fromDate);
  protected readonly toDate = computed(() => this.formData().toDate);
  protected readonly reason = computed(() => this.formData().reason);
  protected readonly declineEvents = computed(() => this.formData().declineEvents);

  // i18n for the shared/ui primitives
  protected readonly fromDateI18n = computed(() => ({
    name: 'fromDate', label: this.i18n().from(), placeholder: this.i18n().date_placeholder(),
  } as DateInputI18n));
  protected readonly toDateI18n = computed(() => ({
    name: 'toDate', label: this.i18n().to(), placeholder: this.i18n().date_placeholder(),
  } as DateInputI18n));
  /** the placeholder is what an emptied reason is saved as */
  protected readonly reasonI18n = computed(() => ({
    name: 'reason', label: this.i18n().reason(), placeholder: DEFAULT_ABSENCE_REASON, helper: '',
  } as TextInputI18n));
  protected readonly declineI18n = computed(() => ({ name: 'declineEvents', label: this.i18n().decline(), helper: '' } as CheckboxI18n));

  protected onFieldChange<K extends keyof AbsenceFormModel>(field: K, value: AbsenceFormModel[K]): void {
    if (value === this.formData()[field]) return;
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [field]: value }));
  }
}
