import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { BexioIdMask, ChVatMask } from '@okr/shared-config';
import { CategoryListModel, City, RoleName, UserModel } from '@okr/shared-models';
import { CategorySelect, Chips, CountrySelect, CountrySelectI18n, DateInput, DateInputI18n, EmailInput, EmailInputI18n, ErrorNote, TextareaInput, TextareaInputI18n, PhoneInput, PhoneInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, hasRole, isFieldShown, NO_HIDDEN_FIELDS } from '@okr/shared-util-core';
import { CITY_LENGTH, DEFAULT_DATE, DEFAULT_EMAIL, DEFAULT_ID, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_ORG_TYPE, DEFAULT_PHONE, DEFAULT_TAGS, DEFAULT_URL, DESCRIPTION_LENGTH, EMAIL_LENGTH, LONG_NAME_LENGTH, NUMBER_LENGTH, PHONE_LENGTH, SHORT_NAME_LENGTH, ZIP_LENGTH } from '@okr/shared-constants';

import { CitySearch } from '@okr/subject-swisscities-ui';
import { OrgI18n, OrgNewFormModel, orgNewFormValidations } from '@okr/subject-org-util';
import { ZefixCompanyDetails } from '@okr/subject-org-data-access';

import { ZefixLookup } from './zefix-lookup';

@Component({
  selector: 'okr-org-new-form',
  standalone: true,
  imports: [
    DateInput, TextInput, Chips, TextareaInput, ErrorNote, EmailInput, PhoneInput,
    CitySearch, CategorySelect, ZefixLookup, CountrySelect,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
  @if (showForm()) {
    <form novalidate>

      <ion-card>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <!---------------------------------------------------
            ORGANISATION 
            --------------------------------------------------->
            @if (isOrgTypeVisible()) {
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-cat-select [category]="types()" [selectedItemName]="type()" (selectedItemNameChange)="onFieldChange('type', $event)" [withAll]="false" [readOnly]="isOrgTypeReadOnly() || isReadOnly()" />
                  <okr-error-note [errors]="typeErrors()" />
                </ion-col>
              </ion-row>
            }

            <ion-row class="ion-align-items-center">
              <ion-col [size]="isLegalEntity() ? 10 : 12">
                <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" autocomplete="organization" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="nameErrors()" />
              </ion-col>
              @if (isLegalEntity()) {
                <ion-col size="2" class="ion-text-center">
                  <okr-zefix-lookup [i18n]="i18n()" [orgName]="name()" (detailsLoaded)="onZefixSelected($event)" />
                </ion-col>
              }
            </ion-row>

            @if (isShown('dateOfFoundation') || isShown('dateOfLiquidation')) {
              <ion-row>
                @if (isShown('dateOfFoundation')) {
                  <ion-col size="12" size-md="6">
                    <okr-date-input [i18n]="dateOfFoundationI18n()" [storeDate]="dateOfFoundation()" (storeDateChange)="onFieldChange('dateOfFoundation', $event)" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="dateOfFoundationErrors()" />
                  </ion-col>
                }
                @if (isShown('dateOfLiquidation')) {
                  <ion-col size="12" size-md="6">
                    <okr-date-input [i18n]="dateOfLiquidationI18n()" [storeDate]="dateOfLiquidation()" (storeDateChange)="onFieldChange('dateOfLiquidation', $event)" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="dateOfLiquidationErrors()" />
                  </ion-col>
                }
              </ion-row>
            }

            <!---------------------------------------------------
            ADDRESSES  
            --------------------------------------------------->
            <ion-row>
              <ion-col size="10">
                <okr-text-input [i18n]="streetNameI18n()" [value]="streetName()" (valueChange)="onFieldChange('streetName', $event)" autocomplete="street-address" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="streetNameErrors()" />                                                                                                                     
              </ion-col>
              <ion-col size="2">
                <okr-text-input [i18n]="streetNumberI18n()" [value]="streetNumber()" (valueChange)="onFieldChange('streetNumber', $event)" [maxLength]="numberLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="streetNumberErrors()" />                                                                                                                     
              </ion-col>
            </ion-row>

            <okr-city-search [countryCode]="countryCode()" (citySelected)="onCitySelected($event)" />

            <ion-row>
              <ion-col size="12" size-md="3">
                <okr-country-select [i18n]="countryCodeI18n()" [value]="countryCode()" (valueChange)="onCountryChange($event)" [readOnly]="isReadOnly()" />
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
            <ion-row>
              <ion-col size="12" size-md="6"> 
                <okr-phone [i18n]="phoneI18n()" [value]="phone()" (valueChange)="onFieldChange('phone', $event)" [maxLength]="phoneLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="phoneErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-email [i18n]="emailI18n()" [value]="email()" (valueChange)="onFieldChange('email', $event)" [maxLength]="emailLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="emailErrors()" />                                                                                                                     
              </ion-col>
              <ion-col size="12">
                <okr-text-input [i18n]="urlI18n()" [value]="url()" (valueChange)="onFieldChange('url', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="urlErrors()" />                                                                                                                     
              </ion-col>
            </ion-row>


            
            @if (isShown('taxId')) {
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="taxIdI18n()" [value]="taxId()" (valueChange)="onFieldChange('taxId', $event)" [mask]="vatMask" [showHelper]=true [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="taxIdErrors()" />
                </ion-col>
              </ion-row>
            }
            @if(isShown('bexioId') && hasRole('admin')) {
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="bexioIdI18n()" [value]="bexioId()" (valueChange)="onFieldChange('bexioId', $event)" [maxLength]="shortNameLength" [mask]="bexioMask" [showHelper]=true [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="bexioIdErrors()" />
                </ion-col>
              </ion-row>
            }
          </ion-grid>
        </ion-card-content>
      </ion-card>

      @if(isShown('tags') && (hasRole('privileged') || hasRole('memberAdmin'))) {
        <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
      }

      @if(isShown('notes') && hasRole('admin')) {
        <okr-textarea-input variant="card" [i18n]="notesI18n()" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)" [errors]="notesErrors()" />
      }
    </form>
  }
  `
})
export class OrgNewForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly emailLength = EMAIL_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly phoneLength = PHONE_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly nameLength = LONG_NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly numberLength = NUMBER_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly zipLength = ZIP_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly cityLength = CITY_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  public readonly i18n = input.required<OrgI18n>();
  protected nameI18n        = computed(() => ({ name: 'name',        label: this.i18n().name_label(),        placeholder: this.i18n().name_placeholder(),        helper: this.i18n().name_helper()        } as TextInputI18n));
  protected streetNameI18n  = computed(() => ({ name: 'streetName',  label: this.i18n().streetName_label(),  placeholder: this.i18n().streetName_placeholder(),  helper: this.i18n().streetName_helper()  } as TextInputI18n));
  protected streetNumberI18n = computed(() => ({ name: 'streetNumber', label: this.i18n().streetNumber_label(), placeholder: this.i18n().streetNumber_placeholder(), helper: this.i18n().streetNumber_helper() } as TextInputI18n));
  protected countryCodeI18n = computed(() => ({ name: 'countryCode', label: this.i18n().countryCode_label(), search: this.i18n().countryCode_search(), helper: this.i18n().countryCode_helper(), empty: this.i18n().countryCode_empty() } as CountrySelectI18n));
  protected zipCodeI18n     = computed(() => ({ name: 'zipCode',     label: this.i18n().zipCode_label(),     placeholder: this.i18n().zipCode_placeholder(),     helper: this.i18n().zipCode_helper()     } as TextInputI18n));
  protected cityI18n        = computed(() => ({ name: 'city',        label: this.i18n().city_label(),        placeholder: this.i18n().city_placeholder(),        helper: this.i18n().city_helper()        } as TextInputI18n));
  protected urlI18n         = computed(() => ({ name: 'url',         label: this.i18n().url_label(),         placeholder: this.i18n().url_placeholder(),         helper: this.i18n().url_helper()         } as TextInputI18n));
  protected taxIdI18n       = computed(() => ({ name: 'taxId',       label: this.i18n().taxId_label(),       placeholder: this.i18n().taxId_placeholder(),       helper: this.i18n().taxId_helper()       } as TextInputI18n));
  protected bexioIdI18n     = computed(() => ({ name: 'bexioId',     label: this.i18n().bexioId_label(),     placeholder: this.i18n().bexioId_placeholder(),     helper: this.i18n().bexioId_helper()     } as TextInputI18n));
  protected notesI18n       = computed(() => ({ name: 'notes', label: this.i18n().notes_label(), placeholder: this.i18n().notes_placeholder() } as TextareaInputI18n));
  protected emailI18n       = computed(() => ({ name: 'email', label: this.i18n().email_label(), placeholder: this.i18n().email_placeholder() } as EmailInputI18n));
  protected phoneI18n       = computed(() => ({ name: 'phone', label: this.i18n().phone_label(), placeholder: this.i18n().phone_placeholder() } as PhoneInputI18n));
  protected dateOfFoundationI18n  = computed(() => ({ name: 'dateOfFoundation',  label: this.i18n().dateOfFoundation_label(),  placeholder: this.i18n().dateOfFoundation_placeholder(),  helper: this.i18n().dateOfFoundation_helper()  } as DateInputI18n));
  protected dateOfLiquidationI18n = computed(() => ({ name: 'dateOfLiquidation', label: this.i18n().dateOfLiquidation_label(), placeholder: this.i18n().dateOfLiquidation_placeholder(), helper: this.i18n().dateOfLiquidation_helper() } as DateInputI18n));

  // inputs
  public formData = model.required<OrgNewFormModel>();
  public currentUser = input.required<UserModel | undefined>();
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  public readonly hiddenFields = input<ReadonlySet<string>>(NO_HIDDEN_FIELDS);
  public isOrgTypeReadOnly = input(false);
  public isOrgTypeVisible = input(true);
  public readonly allTags = input.required<string>();
  public readonly types = input.required<CategoryListModel>();
  public readOnly = computed(() => !hasRole('memberAdmin', this.currentUser()));
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected isLegalEntity = computed(() => this.type() === 'legalEntity');

 // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();
  
  constructor() { effect(() => this.valid.emit(this.orgNewForm().valid())); }

  // validation and errors
  protected readonly orgNewForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, orgNewFormValidations as any));
  private readonly validationResult = vestErrors(this.orgNewForm);
  protected dateOfFoundationErrors = computed(() => this.validationResult().getErrors('dateOfFoundation'));
  protected dateOfLiquidationErrors = computed(() => this.validationResult().getErrors('dateOfLiquidation'));
  protected typeErrors = computed(() => this.validationResult().getErrors('type'));
  protected bexioIdErrors = computed(() => this.validationResult().getErrors('bexioId'));
  protected cityErrors = computed(() => this.validationResult().getErrors('city'));
  protected notesErrors = computed(() => this.validationResult().getErrors('notes'));
  protected taxIdErrors = computed(() => this.validationResult().getErrors('taxId'));
  protected zipCodeErrors = computed(() => this.validationResult().getErrors('zipCode'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected streetNameErrors = computed(() => this.validationResult().getErrors('streetName'));
  protected streetNumberErrors = computed(() => this.validationResult().getErrors('streetNumber'));
  protected phoneErrors = computed(() => this.validationResult().getErrors('phone'));
  protected emailErrors = computed(() => this.validationResult().getErrors('email'));
  protected urlErrors = computed(() => this.validationResult().getErrors('url'));

  /** A hidden field with an error stays on screen, so the user can fix what blocks the save. */
  protected isShown(field: string): boolean {
    return isFieldShown(field, this.hiddenFields(), this.validationResult().getErrors(field));
  }

  // fields
  protected readonly type = computed(() => this.formData().type ?? DEFAULT_ORG_TYPE);
  protected readonly name = computed(() => this.formData().name ?? DEFAULT_NAME);
  protected readonly dateOfFoundation = computed(() => this.formData().dateOfFoundation ?? DEFAULT_DATE);
  protected readonly dateOfLiquidation = computed(() => this.formData().dateOfLiquidation ?? DEFAULT_DATE);
  protected readonly streetName = computed(() => this.formData().streetName ?? DEFAULT_NAME);
  protected readonly streetNumber = computed(() => this.formData().streetNumber ?? '');
  protected readonly zipCode = computed(() => this.formData().zipCode ?? '');
  protected readonly city = computed(() => this.formData().city ?? '');
  protected readonly countryCode = computed(() => this.formData().countryCode ?? '');
  protected readonly phone = computed(() => this.formData().phone ?? DEFAULT_PHONE);
  protected readonly email = computed(() => this.formData().email ?? DEFAULT_EMAIL);
  protected readonly url = computed(() => this.formData().url ?? DEFAULT_URL);
  protected readonly taxId = computed(() => this.formData().taxId ?? DEFAULT_ID);
  protected readonly bexioId = computed(() => this.formData().bexioId ?? DEFAULT_ID);
  protected readonly tags = computed(() => this.formData().tags ?? DEFAULT_TAGS);
  protected readonly notes = computed(() => this.formData().notes ?? DEFAULT_NOTES);

  // passing constants to template
  protected bexioMask = BexioIdMask;
  protected vatMask = ChVatMask;

  /******************************* actions *************************************** */
  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  /** a new country invalidates the zip code and the city that belong to the old one */
  protected onCountryChange(countryCode: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, countryCode: countryCode, zipCode: '', city: '' }));
  }

  protected onZefixSelected(details: ZefixCompanyDetails): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({
      ...vm,
      name: details.name || vm.name,
      taxId: details.taxId || vm.taxId,
      streetName: details.streetName || vm.streetName,
      streetNumber: details.streetNumber || vm.streetNumber,
      countryCode: details.countryCode || vm.countryCode,
      zipCode: details.zipCode || vm.zipCode,
      city: details.city || vm.city,
      notes: details.notes || vm.notes,
    }));
  }

  protected onCitySelected(city: City): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, city: city.name, countryCode: city.countryCode, zipCode: city.zipCode }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
