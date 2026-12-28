import { Component, computed, effect, input, model, output, untracked } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { AddressModel, CategoryListModel, City, RoleName, UserModel } from '@okr/shared-models';
import { CategorySelect, Checkbox, CheckboxI18n, Chips, CountrySelect, CountrySelectI18n, EmailInput, EmailInputI18n, ErrorNote, IbanInput, IbanInputI18n, TextareaInput, TextareaInputI18n, PhoneInput, PhoneInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, hasRole } from '@okr/shared-util-core';
import { CITY_LENGTH, DEFAULT_ADDRESS_CHANNEL, DEFAULT_COUNTRY, DEFAULT_NOTES, DEFAULT_TAGS, DESCRIPTION_LENGTH, EMAIL_LENGTH, LONG_NAME_LENGTH, NAME_LENGTH, NUMBER_LENGTH, PHONE_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';

import { CitySearch } from '@okr/subject-swisscities-ui';
import { addressValidations, AddressesI18n } from '@okr/subject-address-util';

@Component({
  selector: 'okr-address-form',
  standalone: true,
  imports: [
    CategorySelect, TextInput, CitySearch, TextareaInput, Checkbox, CountrySelect,
    EmailInput, PhoneInput, IbanInput, ErrorNote, Chips,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonNote
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
  @if (showForm()) {
  <form novalidate>

    <ion-card>
      <ion-card-content class="ion-no-padding">
        <ion-grid>
          @if (sharedHint()) {
            <ion-row>
              <ion-col size="12">
                <ion-note color="medium">{{ sharedHint() }}</ion-note>
              </ion-col>
            </ion-row>
          }
          @if(hasRole('admin')) {
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
              </ion-col>
            </ion-row>
          }
          <!---------------------------------------------------
            CHANNEL, USAGE, VALUE 
            --------------------------------------------------->
          <ion-row>
            <ion-col size="12" size-md="6">
              <okr-cat-select [category]="addressChannels()!" [selectedItemName]="addressChannel()" (selectedItemNameChange)="onFieldChange('addressChannel', $event)" [withAll]="false" [showHelper]="true" [readOnly]="isReadOnly()" />
              <okr-error-note [errors]="addressChannelErrors()" />
            </ion-col>

            @if(addressChannel() === 'custom') {
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="addressChannelLabelI18n()" [value]="addressChannelLabel()" (valueChange)="onFieldChange('addressChannelLabel', $event)" [showHelper]="true" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="channelLabelError()" />                                                                                                                     
              </ion-col>
            }
          </ion-row>

          <ion-row>
            <ion-col size="12" size-md="6">
              <okr-cat-select [category]="addressUsages()!" [selectedItemName]="addressUsage()" (selectedItemNameChange)="onFieldChange('addressUsage', $event)" [withAll]="false" [showHelper]="true" [readOnly]="isReadOnly()" />
              <okr-error-note [errors]="addressUsageErrors()" />
            </ion-col>

            @if(addressUsage() === 'custom') {
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="addressUsageLabelI18n()" [value]="addressUsageLabel()" (valueChange)="onFieldChange('addressUsageLabel', $event)" [showHelper]="true" [maxLength]="usageLabelLength" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="usageLabelError()" />                                                                                                                     
              </ion-col>
            }
          </ion-row>

          @switch (addressChannel()) {
            @case ('email') {
              <ion-row>
                <ion-col size="12">
                  <okr-email [i18n]="emailI18n()" [value]="email()" (valueChange)="onFieldChange('email', $event)" [maxLength]="emailLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="emailError()" />                                                                                                                     
                </ion-col>
              </ion-row>
            }
            @case ('phone') {
              <ion-row>
                <ion-col size="12"> 
                  <okr-phone [i18n]="phoneI18n()" [value]="phone()" (valueChange)="onFieldChange('phone', $event)" [maxLength]="phoneLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="phoneError()" />                                                                                                                     
                </ion-col>
              </ion-row>
            }
            @case ('postal') {
              <ion-row>
                <ion-col size="8" size-md="9">
                  <okr-text-input [i18n]="streetNameI18n()" [value]="streetName()" (valueChange)="onFieldChange('streetName', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" autocomplete="street-address" />
                  <okr-error-note [errors]="streetNameError()" />                                                                                                                     
                </ion-col>
                <ion-col size="4" size-md="3">
                  <okr-text-input [i18n]="streetNumberI18n()" [value]="streetNumber()" (valueChange)="onFieldChange('streetNumber', $event)" [maxLength]="numberLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="streetNumberError()" />                                                                                                                     
                </ion-col>

                <ion-col size="12">
                  <okr-text-input [i18n]="addressValue2I18n()" [value]="addressValue2()" (valueChange)="onFieldChange('addressValue2', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="addressValue2Errors()" />
                </ion-col>
              </ion-row>
              
              @if(!isReadOnly()) {
                <okr-city-search [countryCode]="countryCode()" (citySelected)="onCitySelected($event)" />
              }

              <ion-row>
                <ion-col size="12" size-md="3">
                  <okr-country-select [i18n]="countryCodeI18n()" [value]="countryCode()"
                      (valueChange)="onCountryChange($event)" [readOnly]="isReadOnly()" />
                </ion-col>

                <ion-col size="12" size-md="3">
                  <okr-text-input [i18n]="zipCodeI18n()" [value]="zipCode()" (valueChange)="onFieldChange('zipCode', $event)" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="zipCodeErrors()" />
                </ion-col>
                
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="cityI18n()" [value]="city()" (valueChange)="onFieldChange('city', $event)" [maxLength]="cityLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="cityErrors()" />
                </ion-col>
              </ion-row>
            }
            @case ('bankaccount') {
              <ion-row>
                <ion-col size="12">
                  <okr-iban [i18n]="ibanI18n()" [value]="iban()" (valueChange)="onFieldChange('iban', $event)" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="ibanError()" />                                                                                                                     
                </ion-col>
              </ion-row>
              @if(hasRole('admin')) {
                <ion-row>
                  <ion-col size="12">
                    <okr-text-input [i18n]="urlI18n()" [value]="url()" (valueChange)="onFieldChange('url', $event)" [maxLength]="urlLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="urlError()" />                                                                                                                     
                  </ion-col>
                </ion-row>
              }
            }
            @default {
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="urlI18n()" [value]="url()" (valueChange)="onFieldChange('url', $event)" [maxLength]="urlLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="urlError()" />                                                                                                                     
                </ion-col>
              </ion-row>
            }
          }

          <!---------------------------------------------------
            OTHER 
            --------------------------------------------------->
          <ion-row>
            @if(isFavorable()) {
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="isFavoriteI18n()" [checked]="isFavorite()" (checkedChange)="onFieldChange('isFavorite', $event)" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="isFavoriteErrors()" />
              </ion-col>  
            }

            @if(isFavorite() === false && addressChannel() === 'email') {
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="isCcI18n()" [checked]="isCc()" (checkedChange)="onFieldChange('isCc', $event)" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="isCcErrors()" />
              </ion-col>  
            }
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>

    @if(hasRole('privileged') || hasRole('memberAdmin')) {
      <okr-chips chipName="tag" [storedChips]="tags()" [allChips]="allTags()" (storedChipsChange)="onFieldChange('tags', $event)"  [readOnly]="isReadOnly()" />
    }
    
    @if(hasRole('admin')) {
      <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="notesErrors()" />
    }
  </form>
  }
` 
})
export class AddressForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly phoneLength = PHONE_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly emailLength = EMAIL_LENGTH;
  protected readonly urlLength = LONG_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  protected readonly usageLabelLength = NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly numberLength = NUMBER_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly cityLength = CITY_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  protected okeyI18n              = computed(() => ({ name: 'okey',              label: this.i18n().okey_label(),              placeholder: this.i18n().okey_placeholder(),              helper: this.i18n().okey_helper()              } as TextInputI18n));
  protected addressChannelLabelI18n = computed(() => ({ name: 'addressChannelLabel', label: this.i18n().channel_label(), placeholder: this.i18n().channel_placeholder(), helper: this.i18n().channel_helper() } as TextInputI18n));
  protected addressUsageLabelI18n = computed(() => ({ name: 'addressUsageLabel', label: this.i18n().usage_label(), placeholder: this.i18n().usage_placeholder(), helper: this.i18n().usage_helper() } as TextInputI18n));
  protected streetNameI18n        = computed(() => ({ name: 'streetName',        label: this.i18n().streetName_label(),        placeholder: this.i18n().streetName_placeholder(),        helper: this.i18n().streetName_helper()        } as TextInputI18n));
  protected streetNumberI18n      = computed(() => ({ name: 'streetNumber',      label: this.i18n().streetNumber_label(),      placeholder: this.i18n().streetNumber_placeholder(),      helper: this.i18n().streetNumber_helper()      } as TextInputI18n));
  protected addressValue2I18n     = computed(() => ({ name: 'addressValue2',     label: this.i18n().addressValue2_label(),     placeholder: this.i18n().addressValue2_placeholder(),     helper: this.i18n().addressValue2_helper()     } as TextInputI18n));
  protected countryCodeI18n       = computed(() => ({ name: 'countryCode',       label: this.i18n().countryCode_label(),       search: this.i18n().countryCode_search(),                 helper: this.i18n().countryCode_helper(),      empty: this.i18n().countryCode_empty() } as CountrySelectI18n));
  protected zipCodeI18n           = computed(() => ({ name: 'zipCode',           label: this.i18n().zipCode_label(),           placeholder: this.i18n().zipCode_placeholder(),           helper: this.i18n().zipCode_helper()           } as TextInputI18n));
  protected cityI18n              = computed(() => ({ name: 'city',              label: this.i18n().city_label(),              placeholder: this.i18n().city_placeholder(),              helper: this.i18n().city_helper()              } as TextInputI18n));
  protected urlI18n               = computed(() => ({ name: 'url',               label: this.i18n().url_label(),               placeholder: this.i18n().url_placeholder(),               helper: this.i18n().url_helper()               } as TextInputI18n));
  protected ibanI18n              = computed(() => ({ name: 'iban',              label: this.i18n().iban_label(),              placeholder: this.i18n().iban_placeholder(),              helper: this.i18n().iban_helper()              } as IbanInputI18n));
  protected notesI18n             = computed(() => ({ name: 'notes',  label: this.i18n().notes_label(),     placeholder: this.i18n().notes_placeholder()     } as TextareaInputI18n));
  protected emailI18n             = computed(() => ({ name: 'email',  label: this.i18n().email_label(),     placeholder: this.i18n().email_placeholder()     } as EmailInputI18n));
  protected phoneI18n             = computed(() => ({ name: 'phone',  label: this.i18n().phone_label(),     placeholder: this.i18n().phone_placeholder()     } as PhoneInputI18n));
  protected isFavoriteI18n        = computed(() => ({ name: 'isFavorite', label: this.i18n().isFavorite_label(), helper: this.i18n().isFavorite_helper() } as CheckboxI18n));
  protected isCcI18n              = computed(() => ({ name: 'isCc',       label: this.i18n().isCc_label(),       helper: this.i18n().isCc_helper()       } as CheckboxI18n));

  // inputs
  public readonly i18n = input.required<AddressesI18n>();
  public readonly formData = model.required<AddressModel>();  
  public readonly currentUser = input<UserModel>();
  /** Set by the host when the row is shared with other tenants and not the user's own (spec 1.193). */
  public readonly sharedHint = input('');
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  public readonly allTags = input.required<string>();
  public readonly addressChannels = input.required<CategoryListModel>();
  public readonly addressUsages = input.required<CategoryListModel>();
  public readonly tenantId = input.required<string>();
  protected readOnly = input(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();
  
  constructor() {
    effect(() => this.valid.emit(this.addressForm().valid()));
    // a postal address without a country defaults to CH, so that the default is also stored
    effect(() => {
      const _data = this.formData();
      if (_data?.addressChannel !== 'postal' || _data?.countryCode) return;
      untracked(() => this.formData.update((vm) => ({ ...vm, countryCode: DEFAULT_COUNTRY })));
    });
  }

  // validation and errors
  // The suite needs tenantId and allTags, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: AddressModel) =>
    addressValidations(model, this.tenantId(), this.allTags());
  protected readonly addressForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));
  private readonly validationResult = vestErrors(this.addressForm);
  protected addressChannelErrors = computed(() => this.validationResult().getErrors('addressChannel'));
  protected addressUsageErrors = computed(() => this.validationResult().getErrors('addressUsage'));
  protected isCcErrors = computed(() => this.validationResult().getErrors('isCc'));
  protected notesErrors = computed(() => this.validationResult().getErrors('notes'));
  protected isFavoriteErrors = computed(() => this.validationResult().getErrors('isFavorite'));
  protected addressValue2Errors = computed(() => this.validationResult().getErrors('addressValue2'));
  protected cityErrors = computed(() => this.validationResult().getErrors('city'));
  protected zipCodeErrors = computed(() => this.validationResult().getErrors('zipCode'));
  protected channelLabelError = computed(() => this.validationResult().getErrors('addressChannelLabel'));
  protected usageLabelError = computed(() => this.validationResult().getErrors('addressUsageLabel'));
  protected emailError = computed(() => this.validationResult().getErrors('email'));
  protected phoneError = computed(() => this.validationResult().getErrors('phone'));
  protected streetNameError = computed(() => this.validationResult().getErrors('streetName'));
  protected streetNumberError = computed(() => this.validationResult().getErrors('streetNumber'));
  protected ibanError = computed(() => this.validationResult().getErrors('iban'));
  protected urlError = computed(() => this.validationResult().getErrors('url'));

  // fields
  protected readonly addressChannel = computed(() => this.formData()?.addressChannel ?? DEFAULT_ADDRESS_CHANNEL);
  protected readonly addressChannelLabel = computed(() => this.formData()?.addressChannelLabel ?? '');
  protected readonly addressUsage = computed(() => this.formData()?.addressUsage ?? (this.formData().parentKey.startsWith('org') ? 'work' : 'home'));
  protected readonly addressUsageLabel = computed(() => this.formData()?.addressUsageLabel ?? '');
  protected readonly email = computed(() => this.formData()?.email ?? '');
  protected readonly phone = computed(() => this.formData()?.phone ?? '');
  protected readonly streetName = computed(() => this.formData()?.streetName ?? '');
  protected readonly streetNumber = computed(() => this.formData()?.streetNumber ?? '');
  protected readonly addressValue2 = computed(() => this.formData()?.addressValue2 ?? '');
  protected readonly countryCode = computed(() => this.formData()?.countryCode || DEFAULT_COUNTRY);
  protected readonly zipCode = computed(() => this.formData()?.zipCode ?? '');
  protected readonly city = computed(() => this.formData()?.city ?? '');
  protected readonly url = computed(() => this.formData()?.url ?? '');
  protected readonly iban = computed(() => this.formData()?.iban ?? '');
  protected isFavorite = computed(() => this.formData()?.isFavorite ?? false);
  protected isCc = computed(() => this.formData()?.isCc ?? false);
  protected isFavorable = computed(() => this.formData()?.isCc === false);
  protected readonly notes = computed(() => this.formData()?.notes ?? DEFAULT_NOTES);
  protected readonly tags = computed(() => this.formData()?.tags ?? DEFAULT_TAGS);
  protected readonly okey = computed(() => this.formData()?.okey ?? '');

  /******************************* actions *************************************** */
  protected onCitySelected(city: City): void {
    this.dirty.emit(true);
    this.formData.update(data => ({
      ...data!,
      city: city.name,
      countryCode: city.countryCode,
      zipCode: city.zipCode
    }));
  }

  /** a new country invalidates the zip code and the city that belong to the old one */
  protected onCountryChange(countryCode: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, countryCode: countryCode, zipCode: '', city: '' }));
  }

  protected onFieldChange(fieldName: string, fieldValue: string | number | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}