import { DatePipe } from '@angular/common';
import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { ChSsnMask } from '@okr/shared-config';
import { SSN_LENGTH } from '@okr/shared-constants';
import { APPLICATION_KIND_VALUES, APPLICATION_STATE_VALUES, ApplicationModel, AvatarInfo, BaseType } from '@okr/shared-models';
import {
  Checkbox, CheckboxI18n, CountrySelect, CountrySelectI18n, DateInput, DateInputI18n, EmailInput, EmailInputI18n, ErrorNote,
  NumberInput, NumberInputI18n, PhoneInput, PhoneInputI18n, RadioGroup, RadioGroupI18n, StringSelect, StringSelectI18n,
  TextInput, TextInputI18n
} from '@okr/shared-ui';
import { AhvFormat, formatAhv, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, fill, getAge } from '@okr/shared-util-core';
import {
  APPLICATION_COURSE_PROPERTY, ApplicationI18n, applicationValidations, isMembershipApplication, needsGuardian, needsSsn, proposeMembershipCategory,
  setPropertyValue, stateI18nSuffix
} from '@okr/application-util';

/**
 * An application (Anmeldung). The parent modal drives saving through the change-confirmation.
 * Once a person is recorded for it (`personKey`), the application is an alias of that person: the
 * personal fields are frozen (the person holds them), only the process data (kind, state, answers) stays editable.
 */
@Component({
  selector: 'okr-application-form',
  standalone: true,
  imports: [
    DatePipe,
    TextInput, EmailInput, PhoneInput, DateInput, CountrySelect, RadioGroup, StringSelect, ErrorNote, Checkbox, NumberInput,
    IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonGrid, IonRow, IonCol, IonItem, IonLabel, IonNote
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        @if (formData().submittedAt) {
          <ion-item lines="none">
            <ion-label>{{ i18n().submitted() }}: {{ formData().submittedAt | date:'dd.MM.yyyy HH:mm' }}</ion-label>
          </ion-item>
        }
        @if (responsibleName(); as responsibleName) {
          <ion-item lines="none">
            <ion-label>{{ i18n().reviewer() }}: {{ responsibleName }}</ion-label>
          </ion-item>
        }
        @if (formData().personKey) {
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">
              @if (personName()) { {{ personLinked() }}<br /> }
              <ion-note>{{ i18n().person_frozen() }}</ion-note>
            </ion-label>
          </ion-item>
        }
        @if (formData().closeReason) {
          <ion-item lines="none">
            <ion-label>{{ i18n().reason() }}: {{ formData().closeReason }}</ion-label>
          </ion-item>
        }

        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n().section_person() }}</ion-card-title></ion-card-header>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="firstNameI18n()" [value]="firstName()" (valueChange)="onFieldChange('firstName', $event)"
                    [autofocus]="true" [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="firstNameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="lastNameI18n()" [value]="lastName()" (valueChange)="onFieldChange('lastName', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="lastNameErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-radio-group [i18n]="genderI18n()" [stringList]="genderValues" [labels]="genderLabels()"
                    [selectedString]="gender()" (selectedStringChange)="onFieldChange('gender', $event)" [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="genderErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="dateOfBirthI18n()" [storeDate]="dateOfBirth()" (storeDateChange)="onFieldChange('dateOfBirth', $event)"
                    autocomplete="bday" [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="dateOfBirthErrors()" />
                </ion-col>
              </ion-row>
              @if (showSsn()) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="ssnIdI18n()" [value]="ssnId()" (valueChange)="onFieldChange('ssnId', $event)"
                      [maxLength]="ssnLength" [mask]="ssnMask" [readOnly]="isFrozen()" />
                    <okr-error-note [errors]="ssnIdErrors()" />
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n().section_contact() }}</ion-card-title></ion-card-header>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-email [i18n]="emailI18n()" [value]="email()" (valueChange)="onFieldChange('email', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="emailErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-phone [i18n]="phoneI18n()" [value]="phone()" (valueChange)="onFieldChange('phone', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="phoneErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n().section_address() }}</ion-card-title></ion-card-header>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="streetNameI18n()" [value]="streetName()" (valueChange)="onFieldChange('streetName', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="streetNameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="streetNumberI18n()" [value]="streetNumber()" (valueChange)="onFieldChange('streetNumber', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="streetNumberErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="zipCodeI18n()" [value]="zipCode()" (valueChange)="onFieldChange('zipCode', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="zipCodeErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="cityI18n()" [value]="city()" (valueChange)="onFieldChange('city', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="cityErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-country-select [i18n]="countryCodeI18n()" [value]="countryCode()" (valueChange)="onFieldChange('countryCode', $event)"
                    [readOnly]="isFrozen()" />
                  <okr-error-note [errors]="countryCodeErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        @if (showGuardian()) {
          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n().section_parent() }}</ion-card-title></ion-card-header>
            <ion-card-content class="ion-no-padding">
              <ion-grid>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="parentFirstNameI18n()" [value]="parentFirstName()" (valueChange)="onFieldChange('parentFirstName', $event)"
                      [readOnly]="isFrozen()" />
                    <okr-error-note [errors]="parentFirstNameErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="parentLastNameI18n()" [value]="parentLastName()" (valueChange)="onFieldChange('parentLastName', $event)"
                      [readOnly]="isFrozen()" />
                    <okr-error-note [errors]="parentLastNameErrors()" />
                  </ion-col>
                </ion-row>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-email [i18n]="parentEmailI18n()" [value]="parentEmail()" (valueChange)="onFieldChange('parentEmail', $event)"
                      [readOnly]="isFrozen()" />
                    <okr-error-note [errors]="parentEmailErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-phone [i18n]="parentPhoneI18n()" [value]="parentPhone()" (valueChange)="onFieldChange('parentPhone', $event)"
                      [readOnly]="isFrozen()" />
                  </ion-col>
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>
        }

        <!-- the process: kind of membership (a course registration has none) and state -->
        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n().section_application() }}</ion-card-title></ion-card-header>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              @if (isMembership()) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-string-select [i18n]="applicationAsI18n()" [stringList]="kindValues" [labels]="kindLabels()"
                      [selectedString]="applicationAs()" (selectedStringChange)="onFieldChange('applicationAs', $event)" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="applicationAsErrors()" />
                  </ion-col>
                  @if (proposal(); as proposal) {
                    <ion-col size="12" size-md="6">
                      <ion-item lines="none">
                        <ion-note>{{ proposal }}</ion-note>
                      </ion-item>
                    </ion-col>
                  }
                </ion-row>
              }
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="stateI18n()" [stringList]="stateValues" [labels]="stateLabels()"
                    [selectedString]="state()" (selectedStringChange)="onFieldChange('state', $event)" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="stateErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <!-- answers the form builder stored as typed properties (spec 1.125 §4.4): only the value may be corrected -->
        @if (propertyRows().length > 0) {
          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n().section_properties() }}</ion-card-title></ion-card-header>
            <ion-card-content class="ion-no-padding">
              <ion-grid>
                <ion-row>
                  @for (row of propertyRows(); track row.key) {
                    <ion-col size="12" size-md="6">
                      @switch (row.type) {
                        @case ('boolean') {
                          <okr-checkbox [i18n]="row.checkboxI18n" [checked]="row.value === true"
                            (checkedChange)="onPropertyChange(row.key, $event)" [readOnly]="isReadOnly()" />
                        }
                        @case ('number') {
                          <okr-number-input [i18n]="row.numberI18n" [value]="row.numberValue"
                            (valueChange)="onPropertyChange(row.key, $event)" [readOnly]="isReadOnly()" />
                        }
                        @default {
                          <okr-text-input [i18n]="row.textI18n" [value]="row.textValue"
                            (valueChange)="onPropertyChange(row.key, $event)" [readOnly]="isReadOnly() || row.fixed" />
                        }
                      }
                      <okr-error-note [errors]="row.errors" />
                    </ion-col>
                  }
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>
        }
      </form>
    }
  `
})
export class ApplicationForm {
  // inputs
  public readonly i18n = input.required<ApplicationI18n>();
  public formData = model.required<ApplicationModel>();
  public readonly readOnly = input(false);
  /** name of the course a course registration is for; shown read-only instead of the course key */
  public readonly courseName = input('');
  /** «Verantwortlich»: the assignee of the application's task (the store reads it); falls back to the legacy reviewer */
  public readonly responsible = input<AvatarInfo | undefined>(undefined);
  /** the name of the person recorded for this application, '' when none or unknown */
  public readonly personName = input('');
  public readonly showForm = input(true);   // toggled by the parent to reset Vest state on cancel

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly applicationForm = form(this.formData, (path) => validateVestTree(path, applicationValidations as any));

  constructor() {
    effect(() => this.valid.emit(this.applicationForm().valid()));
  }

  // constants for the template
  /** kept in step with the cap ssnValidations enforces on this field */
  protected readonly ssnLength = SSN_LENGTH;
  protected readonly ssnMask = ChSsnMask;
  protected readonly genderValues = ['male', 'female'];
  protected readonly kindValues: string[] = APPLICATION_KIND_VALUES;
  protected readonly stateValues: string[] = APPLICATION_STATE_VALUES;

  // state
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  /** the personal fields: frozen once a person is recorded for the application */
  protected readonly isFrozen = computed(() => this.isReadOnly() || !!this.formData().personKey);
  protected readonly responsibleName = computed(() => {
    const r = this.responsible() ?? this.formData().reviewer;
    return r ? [r.name1, r.name2].filter(Boolean).join(' ') : '';
  });
  protected readonly personLinked = computed(() => fill(this.i18n().person_linked(), { name: this.personName() }));
  // a youth application, or an applicant under 18 whatever the kind: the guardian's names are
  // required under 18 (needsGuardian), so the card must show whenever the suite asks for them
  protected readonly showGuardian = computed(() => this.formData().applicationAs === 'youth' || needsGuardian(this.formData()));
  // a course registration asks for no AHV number and no membership kind (data minimisation)
  protected readonly isMembership = computed(() => isMembershipApplication(this.formData()));
  protected readonly showSsn = computed(() => this.isMembership() && needsSsn(this.formData()));
  /** the member category the application suggests — shown only, never written (spec 1.125 §13.1) */
  protected readonly proposal = computed(() => {
    const app = this.formData();
    if (!isMembershipApplication(app) || getAge(app.dateOfBirth ?? '') < 0) return '';
    const labels = {
      junior: this.i18n().proposal_junior(),
      active: this.i18n().proposal_active(),
      candidate: this.i18n().proposal_candidate(),
    };
    return fill(this.i18n().proposal_label(), { category: labels[proposeMembershipCategory(app)] });
  });

  // fields
  protected readonly firstName = computed(() => this.formData().firstName ?? '');
  protected readonly lastName = computed(() => this.formData().lastName ?? '');
  protected readonly gender = computed(() => this.formData().gender ?? '');
  protected readonly dateOfBirth = computed(() => this.formData().dateOfBirth ?? '');
  protected readonly ssnId = computed(() => formatAhv(this.formData().ssnId ?? '', AhvFormat.Friendly));
  protected readonly email = computed(() => this.formData().email ?? '');
  protected readonly phone = computed(() => this.formData().phone ?? '');
  protected readonly streetName = computed(() => this.formData().streetName ?? '');
  protected readonly streetNumber = computed(() => this.formData().streetNumber ?? '');
  protected readonly zipCode = computed(() => this.formData().zipCode ?? '');
  protected readonly city = computed(() => this.formData().city ?? '');
  protected readonly countryCode = computed(() => this.formData().countryCode ?? '');
  protected readonly parentFirstName = computed(() => this.formData().parentFirstName ?? '');
  protected readonly parentLastName = computed(() => this.formData().parentLastName ?? '');
  protected readonly parentEmail = computed(() => this.formData().parentEmail ?? '');
  protected readonly parentPhone = computed(() => this.formData().parentPhone ?? '');
  protected readonly applicationAs = computed(() => this.formData().applicationAs ?? '');
  protected readonly state = computed(() => this.formData().state ?? 'open');

  // errors
  private readonly validationResult = vestErrors(this.applicationForm);
  protected readonly firstNameErrors = computed(() => this.validationResult().getErrors('firstName'));
  protected readonly lastNameErrors = computed(() => this.validationResult().getErrors('lastName'));
  protected readonly genderErrors = computed(() => this.validationResult().getErrors('gender'));
  protected readonly dateOfBirthErrors = computed(() => this.validationResult().getErrors('dateOfBirth'));
  protected readonly ssnIdErrors = computed(() => this.validationResult().getErrors('ssnId'));
  protected readonly emailErrors = computed(() => this.validationResult().getErrors('email'));
  protected readonly phoneErrors = computed(() => this.validationResult().getErrors('phone'));
  protected readonly streetNameErrors = computed(() => this.validationResult().getErrors('streetName'));
  protected readonly streetNumberErrors = computed(() => this.validationResult().getErrors('streetNumber'));
  protected readonly zipCodeErrors = computed(() => this.validationResult().getErrors('zipCode'));
  protected readonly cityErrors = computed(() => this.validationResult().getErrors('city'));
  protected readonly countryCodeErrors = computed(() => this.validationResult().getErrors('countryCode'));
  protected readonly parentFirstNameErrors = computed(() => this.validationResult().getErrors('parentFirstName'));
  protected readonly parentLastNameErrors = computed(() => this.validationResult().getErrors('parentLastName'));
  protected readonly parentEmailErrors = computed(() => this.validationResult().getErrors('parentEmail'));
  protected readonly applicationAsErrors = computed(() => this.validationResult().getErrors('applicationAs'));
  protected readonly stateErrors = computed(() => this.validationResult().getErrors('state'));

  // typed properties — legacy applications have none (Firestore reads skip the model initialiser)
  protected readonly propertyRows = computed(() => (this.formData().properties ?? []).map((p, index) => ({
    key: p.key,
    type: p.type,
    value: p.value,
    numberValue: p.value as number,
    // the course property holds a key nobody can read: show the course's name, and leave it uncorrectable
    fixed: p.key === APPLICATION_COURSE_PROPERTY,
    textValue: p.key === APPLICATION_COURSE_PROPERTY && this.courseName()
      ? this.courseName()
      : (p.value === undefined || p.value === null ? '' : String(p.value)),
    checkboxI18n: { name: p.key, label: p.label, helper: '' } as CheckboxI18n,
    numberI18n: { name: p.key, label: p.label, placeholder: '', helper: '' } as NumberInputI18n,
    textI18n: this.textI18n(p.key, p.label),
    errors: this.validationResult().getErrors(`properties[${index}].value`),
  })));

  // i18n — adapted at the shared/ui boundary
  protected readonly firstNameI18n = computed(() => this.textI18n('firstName', this.i18n().firstname()));
  protected readonly lastNameI18n = computed(() => this.textI18n('lastName', this.i18n().lastname()));
  protected readonly ssnIdI18n = computed(() => this.textI18n('ssnId', this.i18n().ssn()));
  protected readonly streetNameI18n = computed(() => this.textI18n('streetName', this.i18n().street_name()));
  protected readonly streetNumberI18n = computed(() => this.textI18n('streetNumber', this.i18n().street_number()));
  protected readonly zipCodeI18n = computed(() => this.textI18n('zipCode', this.i18n().zip_code()));
  protected readonly cityI18n = computed(() => this.textI18n('city', this.i18n().city()));
  protected readonly parentFirstNameI18n = computed(() => this.textI18n('parentFirstName', this.i18n().parent_first_name()));
  protected readonly parentLastNameI18n = computed(() => this.textI18n('parentLastName', this.i18n().parent_last_name()));
  protected readonly emailI18n = computed(() => ({ name: 'email', label: this.i18n().email(), placeholder: '' } as EmailInputI18n));
  protected readonly parentEmailI18n = computed(() => ({ name: 'parentEmail', label: this.i18n().parent_email(), placeholder: '' } as EmailInputI18n));
  protected readonly phoneI18n = computed(() => ({ name: 'phone', label: this.i18n().phone(), placeholder: '' } as PhoneInputI18n));
  protected readonly parentPhoneI18n = computed(() => ({ name: 'parentPhone', label: this.i18n().parent_phone(), placeholder: '' } as PhoneInputI18n));
  protected readonly dateOfBirthI18n = computed(() => ({ name: 'dateOfBirth', label: this.i18n().date_of_birth(), placeholder: '' } as DateInputI18n));
  protected readonly countryCodeI18n = computed(() => ({ name: 'countryCode', label: this.i18n().country_code() } as CountrySelectI18n));
  protected readonly genderI18n = computed(() => ({ name: 'gender', label: this.i18n().gender() } as RadioGroupI18n));
  protected readonly genderLabels = computed(() => [this.i18n().gender_male(), this.i18n().gender_female()]);
  protected readonly applicationAsI18n = computed(() => ({ name: 'applicationAs', label: this.i18n().application() } as StringSelectI18n));
  protected readonly kindLabels = computed(() => [this.i18n().kind_youth(), this.i18n().kind_adult(), this.i18n().kind_transfer()]);
  protected readonly stateI18n = computed(() => ({ name: 'state', label: this.i18n().state() } as StringSelectI18n));
  protected readonly stateLabels = computed(() => {
    const i18n = this.i18n() as unknown as Record<string, (() => string) | undefined>;
    return APPLICATION_STATE_VALUES.map(s => i18n[stateI18nSuffix(s)]?.() ?? s);
  });

  protected onFieldChange(fieldName: keyof ApplicationModel, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected onPropertyChange(key: string, value: BaseType | null): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, properties: setPropertyValue(vm.properties, key, value) }));
  }

  private textI18n(name: string, label: string): TextInputI18n {
    return { name, label, placeholder: '', helper: '' };
  }
}
