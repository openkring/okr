import { Component, computed, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { CategoryListModel, CONTRACT_TYPES, FormDefinitionModel } from '@okr/shared-models';
import { DateInput, DateInputI18n, ErrorNote, StringSelect, StringSelectI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { autofocusFirstField, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { ModelSelectChoice } from '@okr/shared-util-core';

import { CONFIDENTIALITY_LEVELS, ContractStandardFields, contractWizardValidations, ContractWizardI18n } from '@okr/business-contract-util';
import { FieldOtherI18n, FieldPickI18n, FormRenderer } from '@okr/forms-ui';

/**
 * Step 3 of the contract wizard (spec 1.246): the standard fields of the contract, and below them the form of the
 * template. The answers live in the parent: `answers` is read once, when the form of the template is built.
 */
@Component({
  selector: 'okr-contract-wizard-details-form',
  standalone: true,
  imports: [DateInput, ErrorNote, FormRenderer, StringSelect, TextInput, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonRow],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    ion-card-title { font-size: 1rem; }
  `],
  template: `
    <form novalidate>
      <ion-card>
        <ion-card-header><ion-card-title>{{ i18n().section_general() }}</ion-card-title></ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="nameI18n()" [value]="formData().name" (valueChange)="onFieldChange('name', $event)"
                  [maxLength]="longNameLength" [readOnly]="false" />
                <okr-error-note [errors]="nameErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-string-select [i18n]="contractTypeI18n()" [selectedString]="formData().contractType"
                  (selectedStringChange)="onFieldChange('contractType', $event)"
                  [stringList]="contractTypes" [labels]="contractTypeLabels()" [readOnly]="false" />
                <okr-error-note [errors]="contractTypeErrors()" />
              </ion-col>
            </ion-row>
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="startDateI18n()" [storeDate]="formData().startDate"
                  (storeDateChange)="onFieldChange('startDate', $event)" [readOnly]="false" />
                <okr-error-note [errors]="startDateErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="endDateI18n()" [storeDate]="formData().endDate"
                  (storeDateChange)="onFieldChange('endDate', $event)" [showHelper]="true" [readOnly]="false" />
                <okr-error-note [errors]="endDateErrors()" />
              </ion-col>
            </ion-row>
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="contractNumberI18n()" [value]="formData().contractNumber" (valueChange)="onFieldChange('contractNumber', $event)"
                  [maxLength]="shortNameLength" [readOnly]="false" />
                <okr-error-note [errors]="contractNumberErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-string-select [i18n]="confidentialityI18n()" [selectedString]="formData().confidentiality"
                  (selectedStringChange)="onFieldChange('confidentiality', $event)"
                  [stringList]="confidentialityLevels" [labels]="confidentialityLabels()" [readOnly]="false" />
                <okr-error-note [errors]="confidentialityErrors()" />
              </ion-col>
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>
    </form>

    <!-- a form of its own, so outside the one above -->
    <ion-card>
      <ion-card-header><ion-card-title>{{ i18n().wizard_answers_title() }}</ion-card-title></ion-card-header>
      <ion-card-content class="ion-no-padding">
        <okr-form-renderer [definition]="definition()" [showSubmit]="false" [prefill]="answers()"
          [categories]="categories()" [choices]="choices()" [otherI18n]="otherI18n()" [pickI18n]="pickI18n()"
          (valueChange)="answersChange.emit($event)" (validChange)="answersValid.emit($event)" />
      </ion-card-content>
    </ion-card>
  `,
})
export class ContractWizardDetailsForm {
  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly longNameLength = LONG_NAME_LENGTH;
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly contractTypes: string[] = CONTRACT_TYPES;
  protected readonly confidentialityLevels: string[] = CONFIDENTIALITY_LEVELS;

  // inputs
  public readonly i18n = input.required<ContractWizardI18n>();
  public readonly formData = model.required<ContractStandardFields>();
  public readonly definition = input.required<FormDefinitionModel>();
  public readonly answers = input.required<Record<string, unknown>>();
  public readonly categories = input<CategoryListModel[]>([]);
  public readonly choices = input<Record<string, ModelSelectChoice[]>>({});
  public readonly otherI18n = input.required<FieldOtherI18n>();
  public readonly pickI18n = input.required<FieldPickI18n>();

  // outputs
  public readonly answersChange = output<Record<string, unknown>>();
  /** the form of the template is valid: once when it is built, then on every change */
  public readonly answersValid = output<boolean>();

  protected readonly wizardForm = form(this.formData, (path) => validateVestTree(path, contractWizardValidations));
  private readonly validationResult = vestErrors(this.wizardForm);
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly contractTypeErrors = computed(() => this.validationResult().getErrors('contractType'));
  protected readonly contractNumberErrors = computed(() => this.validationResult().getErrors('contractNumber'));
  protected readonly startDateErrors = computed(() => this.validationResult().getErrors('startDate'));
  protected readonly endDateErrors = computed(() => this.validationResult().getErrors('endDate'));
  protected readonly confidentialityErrors = computed(() => this.validationResult().getErrors('confidentiality'));

  // labels
  protected readonly nameI18n = computed(() => this.text('name', this.i18n().name_label(), this.i18n().name_placeholder()));
  protected readonly contractNumberI18n = computed(() => this.text('contractNumber', this.i18n().contractNumber_label()));
  protected readonly startDateI18n = computed(() => this.date('startDate', this.i18n().startDate_label()));
  protected readonly endDateI18n = computed(() => this.date('endDate', this.i18n().endDate_label(), this.i18n().endDate_helper()));
  protected readonly contractTypeI18n = computed<StringSelectI18n>(() => ({ name: 'contractType', label: this.i18n().contractType_label() }));
  protected readonly confidentialityI18n = computed<StringSelectI18n>(() => ({ name: 'confidentiality', label: this.i18n().confidentiality_label() }));
  protected readonly contractTypeLabels = computed(() => CONTRACT_TYPES.map((type) => this.i18n()[`type_${type}`]()));
  protected readonly confidentialityLabels = computed(() => CONFIDENTIALITY_LEVELS.map((level) => this.i18n()[`confidentiality_${level}`]()));

  public constructor() {
    autofocusFirstField(); // this form opens on a page, no modal header does it
  }

  protected onFieldChange<K extends keyof ContractStandardFields>(field: K, value: string): void {
    this.formData.update((data) => (data[field] === value ? data : { ...data, [field]: value }));
  }

  private text(name: string, label: string, placeholder = ''): TextInputI18n {
    return { name, label, placeholder, helper: '' };
  }

  private date(name: string, label: string, helper = ''): DateInputI18n {
    return { name, label, placeholder: '', helper };
  }
}
