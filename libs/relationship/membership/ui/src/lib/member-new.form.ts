import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonAvatar, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonItem, IonLabel, IonRow } from '@ionic/angular';

import { BexioIdMask, ChSsnMask } from '@okr/shared-config';
import { CategoryListModel, City, RoleName, UserModel } from '@okr/shared-models';
import { CategorySelect, Chips, DateInput, DateInputI18n, EmailInput, EmailInputI18n, ErrorNote, TextareaInput, TextareaInputI18n, PhoneInput, PhoneInputI18n, TextInput, TextInputI18n, ImgDirective } from '@okr/shared-ui';
import { coerceBoolean, getTodayStr, hasRole, isFieldShown, NO_HIDDEN_FIELDS } from '@okr/shared-util-core';
import { CITY_LENGTH, DEFAULT_DATE, DEFAULT_EMAIL, DEFAULT_GENDER, DEFAULT_ID, DEFAULT_KEY, DEFAULT_LOCALE, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PHONE, DEFAULT_TAGS, DEFAULT_URL, DESCRIPTION_LENGTH, EMAIL_LENGTH, LONG_NAME_LENGTH, NUMBER_LENGTH, PHONE_LENGTH, SHORT_NAME_LENGTH, ZIP_LENGTH } from '@okr/shared-constants';
import { AhvFormat, formatAhv, validateVestTree, vestErrors } from '@okr/shared-util-angular';

import { AvatarPipe } from '@okr/avatar-ui';
import { CitySearch } from '@okr/subject-swisscities-ui';
import { MembershipI18n, MemberNewFormModel, memberNewFormValidations } from '@okr/relationship-membership-util';

@Component({
  selector: 'okr-member-new-form',
  standalone: true,
  imports: [
    ImgDirective, AvatarPipe,
    TextInput, DateInput, CategorySelect, Chips, TextareaInput,
    ErrorNote, PhoneInput, EmailInput,
    CitySearch,
    IonGrid, IonRow, IonCol, IonItem, IonAvatar, IonButton, IonLabel, IonCard, IonCardHeader, IonCardTitle, IonCardContent
  ],
  styles: [`ion-thumbnail { width: 30px; height: 30px; }`],
  template: `
    <form novalidate>

      <!-------------------------------------- PERSON ------------------------------------->
      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n().person_details() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row> 
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="firstNameI18n()" [value]="firstName()" (valueChange)="onFieldChange('firstName', $event)" autocomplete="given-name" [readOnly]="isReadOnly()" [autofocus]="true" [maxLength]="longNameLength" />
                <okr-error-note [errors]="firstNameErrors()" />
              </ion-col>

              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="lastNameI18n()" [value]="lastName()" (valueChange)="onFieldChange('lastName', $event)" autocomplete="family-name" [readOnly]="isReadOnly()" [maxLength]="longNameLength" />
                <okr-error-note [errors]="lastNameErrors()" />
              </ion-col>
            </ion-row>

            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-cat-select [category]="genders()!" [selectedItemName]="gender()" (selectedItemNameChange)="onFieldChange('gender', $event)" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="genderErrors()" />
              </ion-col>
            </ion-row>

            @if(isShown('dateOfBirth') || isShown('dateOfDeath')) {
            <ion-row>
              @if(isShown('dateOfBirth')) {
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="dateOfBirthI18n()" [storeDate]="dateOfBirth()" (storeDateChange)="onFieldChange('dateOfBirth', $event)" [locale]="locale()" [readOnly]="isReadOnly()" autocomplete="bday" [allowPartial]="true" />
                <okr-error-note [errors]="dateOfBirthErrors()" />
              </ion-col>
              }

              @if(isShown('dateOfDeath')) {
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="dateOfDeathI18n()" [storeDate]="dateOfDeath()" (storeDateChange)="onFieldChange('dateOfDeath', $event)" [locale]="locale()" [readOnly]="isReadOnly()" [allowPartial]="true" />
                <okr-error-note [errors]="dateOfDeathErrors()" />
              </ion-col>
              }
            </ion-row>
            }
          </ion-grid>
        </ion-card-content>
      </ion-card>

      <!-------------------------------------- ADDRESSES ------------------------------------->
      @if(showAddressInputs()) {
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ i18n().person_address() }}</ion-card-title>
          </ion-card-header>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              @if(showPostalInputs()) {
              <ion-row>
                <ion-col size="9">
                  <okr-text-input [i18n]="streetNameI18n()" [value]="streetName()" (valueChange)="onFieldChange('streetName', $event)" autocomplete="street-address" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="streetNameErrors()" />
                </ion-col>
                <ion-col size="3">
                  <okr-text-input [i18n]="streetNumberI18n()" [value]="streetNumber()" (valueChange)="onFieldChange('streetNumber', $event)" [maxLength]="numberLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="streetNumberErrors()" />
                </ion-col>
              </ion-row>

              <okr-city-search [countryCode]="countryCode()" (citySelected)="onCitySelected($event)" [setFocus]="false" />

              <ion-row>
                <ion-col size="12" size-md="3">
                  <okr-text-input [i18n]="countryCodeI18n()" [value]="countryCode()" (valueChange)="onFieldChange('countryCode', $event)" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="countryCodeErrors()" />
                </ion-col>

                <ion-col size="12" size-md="3">
                  <okr-text-input [i18n]="zipCodeI18n()" [value]="zipCode()" (valueChange)="onFieldChange('zipCode', $event)" [maxLength]="zipLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="zipCodeErrors()" />
                </ion-col>

                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="cityI18n()" [value]="city()" (valueChange)="onFieldChange('city', $event)" [maxLength]="cityLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="cityErrors()" />
                </ion-col>
              </ion-row>
              }

              <ion-row>
                <ion-col size="12" size-md="6"> 
                  <okr-phone [i18n]="phoneI18n()" [value]="phone()" (valueChange)="onFieldChange('phone', $event)" [maxLength]="phoneLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="phoneErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-email [i18n]="emailI18n()" [value]="email()" (valueChange)="onFieldChange('email', $event)" [maxLength]="emailLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="emailErrors()" />                                                                                                                     
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="webI18n()" [value]="web()" (valueChange)="onFieldChange('web', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="webErrors()" />                                                                                                                     
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      } <!-- end of address inputs -->

      <!-------------------------------------- OTHER ------------------------------------->
      @if(isShown('ssnId') || isShown('bexioId')) {
      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n().person_misc() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              @if(isShown('ssnId')) {
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="ssnIdI18n()" [value]="ssnId()" (valueChange)="onFieldChange('ssnId', $event)" [maxLength]=16 [mask]="ssnMask" [showHelper]=true [readOnly]="isReadOnly()" [copyable]=true />
              </ion-col>
              }
              @if(isShown('bexioId')) {
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="bexioIdI18n()" [value]="bexioId()" (valueChange)="onFieldChange('bexioId', $event)" [maxLength]="shortNameLength" [mask]="bexioMask" [showHelper]=true [readOnly]="isReadOnly()" />                                        
                <okr-error-note [errors]="bexioIdErrors()" />
              </ion-col>
              }
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>
      }

      <!-------------------------------------- MEMBERSHIP ------------------------------------->
      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n().person_membership() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
              <ion-row>
                <ion-col size="9">
                  <ion-item lines="none">
                    <ion-avatar slot="start">
                      <img okrImg src="{{ 'org.' + orgKey() | avatar }}" alt="Avatar Logo of Organization" />
                    </ion-avatar>
                    <ion-label>{{ orgName() }}</ion-label>
                  </ion-item>
                </ion-col>
                <ion-col size="3">
                  <ion-item lines="none">
                  <ion-button slot="start" fill="clear" (click)="selectClicked.emit()">{{ i18n().select() }}</ion-button>
                  </ion-item>
                </ion-col>
              </ion-row>
              <ion-row>
                @if(membershipCategories(); as categories) {
                  <ion-col size="12">
                    <okr-cat-select [category]="categories" [selectedItemName]="currentMembershipCategoryItem()" (selectedItemNameChange)="onFieldChange('category', $event)" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="categoryErrors()" />
                  </ion-col>
                }
                <ion-col size="12">
                  <okr-date-input [i18n]="dateOfEntryI18n()" [storeDate]="dateOfEntry()" (storeDateChange)="onFieldChange('dateOfEntry', $event)" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="dateOfEntryErrors()" />
                </ion-col>      
              </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>
    
      @if(isShown('tags')) {
        <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
      }
      @if(isShown('notes') && hasRole('admin')) {
        <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="notesErrors()" />
      }
    </form>
  `
})
export class MemberNewForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly emailLength = EMAIL_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly phoneLength = PHONE_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly numberLength = NUMBER_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly zipLength = ZIP_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly cityLength = CITY_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  // inputs
  public readonly i18n = input.required<MembershipI18n>();
  public readonly formData = model.required<MemberNewFormModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly showAddressInputs = input(true);
  /** false for a user who may not write postal rows (spec 1.164 §6.5, e.g. a group admin): email/phone/web stay */
  public readonly showPostalInputs = input(true);
  public readonly allTags = input.required<string>();
  public readonly tenantId = input.required<string>();
  public readonly genders = input.required<CategoryListModel>();
  public readonly locale = input<string>(DEFAULT_LOCALE);
  public readonly readOnly = input(true);
  /** fields the tenant hides; a hidden field with a validation error is still shown */
  public readonly hiddenFields = input<ReadonlySet<string>>(NO_HIDDEN_FIELDS);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  // optional: a tenant without the list gets no category picker, the same as in membership.form
  public membershipCategories = input<CategoryListModel | undefined>();
  
  // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();
  public selectClicked = output<void>();

  // signal form — wraps formData with the Vest suite (it only takes (model, field?))
  protected readonly memberNewForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, memberNewFormValidations as any));

  // validation and errors
  private readonly validationResult = vestErrors(this.memberNewForm);
  protected categoryErrors = computed(() => this.validationResult().getErrors('category'));
  protected dateOfBirthErrors = computed(() => this.validationResult().getErrors('dateOfBirth'));
  protected dateOfDeathErrors = computed(() => this.validationResult().getErrors('dateOfDeath'));
  protected dateOfEntryErrors = computed(() => this.validationResult().getErrors('dateOfEntry'));
  protected genderErrors = computed(() => this.validationResult().getErrors('gender'));
  protected bexioIdErrors = computed(() => this.validationResult().getErrors('bexioId'));
  protected cityErrors = computed(() => this.validationResult().getErrors('city'));
  protected countryCodeErrors = computed(() => this.validationResult().getErrors('countryCode'));
  protected notesErrors = computed(() => this.validationResult().getErrors('notes'));
  protected zipCodeErrors = computed(() => this.validationResult().getErrors('zipCode'));
  protected firstNameErrors = computed(() => this.validationResult().getErrors('firstName'));
  protected lastNameErrors = computed(() => this.validationResult().getErrors('lastName'));
  protected streetNameErrors = computed(() => this.validationResult().getErrors('streetName'));
  protected streetNumberErrors = computed(() => this.validationResult().getErrors('streetNumber'));
  protected phoneErrors = computed(() => this.validationResult().getErrors('phone'));
  protected emailErrors = computed(() => this.validationResult().getErrors('email'));
  protected webErrors = computed(() => this.validationResult().getErrors('web'));

  // fields
  protected readonly firstName = computed(() => this.formData().firstName ?? DEFAULT_NAME);
  protected readonly lastName = computed(() => this.formData().lastName ?? DEFAULT_NAME);
  protected readonly dateOfBirth = computed(() => this.formData().dateOfBirth ?? DEFAULT_DATE);
  protected readonly dateOfDeath = computed(() => this.formData().dateOfDeath ?? DEFAULT_DATE);
  protected readonly gender = computed(() => this.formData().gender ?? DEFAULT_GENDER);
  protected readonly ssnId = computed(() => formatAhv(this.formData().ssnId ?? '', AhvFormat.Friendly));
  protected readonly bexioId = computed(() => this.formData().bexioId ?? DEFAULT_ID);
  protected readonly tags = computed(() => this.formData().tags ?? DEFAULT_TAGS);
  protected readonly notes = computed(() => this.formData().notes ?? DEFAULT_NOTES);

  // address
  protected readonly streetName = computed(() => this.formData().streetName ?? DEFAULT_NAME);
  protected readonly streetNumber = computed(() => this.formData().streetNumber ?? '');
  protected readonly zipCode = computed(() => this.formData().zipCode ?? '');
  protected readonly city = computed(() => this.formData().city ?? '');
  protected readonly countryCode = computed(() => this.formData().countryCode ?? '');
  protected readonly phone = computed(() => this.formData().phone ?? DEFAULT_PHONE);
  protected readonly email = computed(() => this.formData().email ?? DEFAULT_EMAIL);
  protected readonly web = computed(() => this.formData().web ?? DEFAULT_URL);

  // membership
  protected readonly orgKey = computed(() => this.formData().orgKey ?? DEFAULT_KEY);
  protected readonly orgName = computed(() => this.formData().orgName ?? DEFAULT_NAME);
  protected readonly currentMembershipCategoryItem = computed(() => this.formData().category ?? '');
  protected readonly dateOfEntry = computed(() => this.formData().dateOfEntry ?? getTodayStr());

  // i18n — all field translations come from the i18n input
  protected firstNameI18n = computed(() => ({ name: 'firstName', label: this.i18n().firstname_label(), placeholder: this.i18n().firstname_placeholder(), helper: this.i18n().firstname_helper() }) as TextInputI18n);
  protected lastNameI18n = computed(() => ({ name: 'lastName', label: this.i18n().lastname_label(), placeholder: this.i18n().lastname_placeholder(), helper: this.i18n().lastname_helper() }) as TextInputI18n);
  protected streetNameI18n = computed(() => ({ name: 'streetName', label: this.i18n().streetname_label(), placeholder: this.i18n().streetname_placeholder(), helper: this.i18n().streetname_helper() }) as TextInputI18n);
  protected streetNumberI18n = computed(() => ({ name: 'streetNumber', label: this.i18n().streetnumber_label(), placeholder: this.i18n().streetnumber_placeholder(), helper: this.i18n().streetnumber_helper() }) as TextInputI18n);
  protected countryCodeI18n = computed(() => ({ name: 'countryCode', label: this.i18n().countrycode_label(), placeholder: this.i18n().countrycode_placeholder(), helper: this.i18n().countrycode_helper() }) as TextInputI18n);
  protected zipCodeI18n = computed(() => ({ name: 'zipCode', label: this.i18n().zipcode_label(), placeholder: this.i18n().zipcode_placeholder(), helper: this.i18n().zipcode_helper() }) as TextInputI18n);
  protected cityI18n = computed(() => ({ name: 'city', label: this.i18n().city_label(), placeholder: this.i18n().city_placeholder(), helper: this.i18n().city_helper() }) as TextInputI18n);
  protected webI18n = computed(() => ({ name: 'web', label: this.i18n().web_label(), placeholder: this.i18n().web_placeholder(), helper: this.i18n().web_helper() }) as TextInputI18n);
  protected ssnIdI18n = computed(() => ({ name: 'ssnId', label: this.i18n().ssnId_label(), placeholder: this.i18n().ssnId_placeholder(), helper: this.i18n().ssnId_helper() }) as TextInputI18n);
  protected bexioIdI18n = computed(() => ({ name: 'bexioId', label: this.i18n().bexioId_label(), placeholder: this.i18n().bexioId_placeholder(), helper: this.i18n().bexioId_helper() }) as TextInputI18n);
  protected notesI18n = computed(() => ({ name: 'notes', label: this.i18n().notes_label(), placeholder: this.i18n().notes_placeholder() } as TextareaInputI18n));
  protected emailI18n = computed(() => ({ name: 'email', label: this.i18n().email_label(), placeholder: this.i18n().email_placeholder() } as EmailInputI18n));
  protected phoneI18n = computed(() => ({ name: 'phone', label: this.i18n().phone_label(), placeholder: this.i18n().phone_placeholder() } as PhoneInputI18n));
  protected dateOfBirthI18n = computed(() => ({ name: 'dateOfBirth', label: this.i18n().dateOfBirth_label(), placeholder: this.i18n().dateOfBirth_placeholder(), helper: this.i18n().dateOfBirth_helper() } as DateInputI18n));
  protected dateOfDeathI18n = computed(() => ({ name: 'dateOfDeath', label: this.i18n().dateOfDeath_label(), placeholder: this.i18n().dateOfDeath_placeholder(), helper: this.i18n().dateOfDeath_helper() } as DateInputI18n));
  protected dateOfEntryI18n = computed(() => ({ name: 'dateOfEntry', label: this.i18n().dateOfEntry_label(), placeholder: this.i18n().dateOfEntry_placeholder(), helper: this.i18n().dateOfEntry_helper() } as DateInputI18n));

  // passing constants to template
  protected bexioMask = BexioIdMask;
  protected ssnMask = ChSsnMask;

  constructor() {
    effect(() => this.valid.emit(this.memberNewForm().valid()));
  }

  protected onCitySelected(city: City): void {
    this.formData.update((vm) => ({ ...vm, city: city.name, countryCode: city.countryCode, zipCode: city.zipCode }));
  }

  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected isShown(field: string): boolean {
    return isFieldShown(field, this.hiddenFields(), this.validationResult().getErrors(field));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
