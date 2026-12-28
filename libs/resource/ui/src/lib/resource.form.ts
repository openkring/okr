import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { BaseProperty, CategoryListModel, ResourceModel, RoleName, UserModel } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, CategorySelect, Chips, Color, ErrorNote, TextareaInput, TextareaInputI18n, NumberInput, NumberInputI18n, PropertyList, TextInput, TextInputI18n } from '@okr/shared-ui';
import { canHaveCox, coerceBoolean, getYear, hasRole, isFieldShown, NO_HIDDEN_FIELDS } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { COMMENT_LENGTH, DEFAULT_CAR_TYPE, DEFAULT_GENDER, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PET_TYPE, DEFAULT_PRICE, DEFAULT_RBOAT_TYPE, DEFAULT_RBOAT_USAGE, DEFAULT_TAGS, DESCRIPTION_LENGTH, LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';

import { getUsageForYear, ResourceI18n, resourceValidations, getKeyNr, getLockerNr, setUsageFromYear } from '@okr/resource-util';

@Component({
  selector: 'okr-resource-form',
  standalone: true,
  imports: [
    Checkbox, Chips, TextareaInput, PropertyList, TextInput, NumberInput, ErrorNote, CategorySelect, Color,
    IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonGrid, IonRow, IonCol
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>

        @switch(resourceType()) {
          <!-- ***************************************** ROWING BOAT ***************************************** -->
          @case('rboat') {
            <ion-card>
              <ion-card-header>
                <ion-card-title>{{ i18n().rboat_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12">
                      <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="nameErrors()" />
                    </ion-col>
                    <ion-col size="12">
                      <okr-cat-select [category]="subTypes()!" [selectedItemName]="subType()" (selectedItemNameChange)="onFieldChange('subType', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="subTypeErrors()" />
                    </ion-col>
                    @if(showCox()) {
                      <ion-col size="12">
                        <!-- 8x only: the Logbuch then asks for a cox (TripModel.cox) when this boat goes out -->
                        <okr-checkbox [i18n]="hasCoxI18n()" [checked]="hasCox()" (checkedChange)="onFieldChange('hasCox', $event)" [showHelper]="true" [readOnly]="isReadOnly()" />
                      </ion-col>
                    }
                    <ion-col size="12">
                      <!-- shows THIS season's allocation, not the raw multi-year string — see onUsageChange -->
                      <okr-cat-select [category]="usages()!" [selectedItemName]="usage()" (selectedItemNameChange)="onUsageChange($event)" [withAll]="false" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="usageErrors()" />
                    </ion-col>
                    @if(isShown('load')) {
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="loadI18n()" [value]="load()" (valueChange)="onFieldChange('load', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="loadErrors()" />
                      </ion-col>
                    }
                    @if(isShown('currentValue')) {
                      <ion-col size="12" size-md="6">
                        <okr-number-input [i18n]="currentValueI18n()" [value]="currentValue()" (valueChange)="onFieldChange('currentValue', $event)" [maxLength]=10 [showHelper]=true [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="currentValueErrors()" />
                      </ion-col>
                    }
                    @if(isShown('color')) {
                      <ion-col size="12" size-md="6">
                        <okr-color [label]="colorLabel()" [hexColor]="hexColor()" (hexColorChange)="onFieldChange('color', $event)" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="hexColorErrors()" />
                      </ion-col>
                    }
                    @if(isShown('tripAlert')) {
                      <ion-col size="12">
                        <!-- shown as a warning banner in the trip edit modal whenever this boat is selected -->
                        <okr-textarea-input [i18n]="tripAlertI18n()" [value]="tripAlert()" (valueChange)="onFieldChange('tripAlert', $event)" [maxLength]="commentLength" [rows]="2" [showHelper]="true" [clearable]="true" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="tripAlertErrors()" />
                      </ion-col>
                    }
                    @if(showLock()) {
                      <ion-col size="12">
                        <!-- an open-ended lock reservation; the Logbuch notice above is shown as its reason -->
                        <okr-checkbox [i18n]="lockedI18n()" [checked]="locked()" (checkedChange)="onLockedChange($event)" [showHelper]="true" [readOnly]="isReadOnly()" />
                      </ion-col>
                    }
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }

          <!-- *****************************************  BOAT ***************************************** -->
          @case('boat') {
            <ion-card>
              <ion-card-header>
                <ion-card-title>{{ i18n().boat_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12">
                      <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="nameErrors()" />
                    </ion-col>
<!--                   tbd. boat subtype and category
                    <ion-col size="12">
                      <okr-cat-select [category]="subTypes()!" [selectedItemName]="subType()" (selectedItemNameChange)="onFieldChange('subType', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="subTypeErrors()" />
                    </ion-col> -->
                    @if(isShown('load')) {
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="loadI18n()" [value]="load()" (valueChange)="onFieldChange('load', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="loadErrors()" />
                      </ion-col>
                    }
                    @if(isShown('currentValue')) {
                      <ion-col size="12" size-md="6">
                        <okr-number-input [i18n]="currentValueI18n()" [value]="currentValue()" (valueChange)="onFieldChange('currentValue', $event)" [maxLength]=10 [showHelper]=true [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="currentValueErrors()" />
                      </ion-col>
                    }
                    @if(isShown('color')) {
                      <ion-col size="12" size-md="6">
                        <okr-color [label]="colorLabel()" [hexColor]="hexColor()" (hexColorChange)="onFieldChange('color', $event)" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="hexColorErrors()" />
                      </ion-col>
                    }
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }

          <!-- ***************************************** CAR ***************************************** -->
          @case('car') {
            <ion-card>
              <ion-card-header>
                <ion-card-title>{{ i18n().car_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12">
                      <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="nameErrors()" />
                    </ion-col>
                    <ion-col size="12">
                      <okr-cat-select [category]="subTypes()!" [selectedItemName]="subType()" (selectedItemNameChange)="onFieldChange('subType', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="subTypeErrors()" />
                    </ion-col>
                    @if(isShown('load')) {
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="loadI18n()" [value]="load()" (valueChange)="onFieldChange('load', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="loadErrors()" />
                      </ion-col>
                    }
                    @if(isShown('currentValue')) {
                      <ion-col size="12" size-md="6">
                        <okr-number-input [i18n]="currentValueI18n()" [value]="currentValue()" (valueChange)="onFieldChange('currentValue', $event)" [maxLength]=10 [showHelper]=true [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="currentValueErrors()" />
                      </ion-col>
                    }
                    @if(isShown('color')) {
                      <ion-col size="12" size-md="6">
                        <okr-color [label]="colorLabel()" [hexColor]="hexColor()" (hexColorChange)="onFieldChange('color', $event)" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="hexColorErrors()" />
                      </ion-col>
                    }
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }

          <!-- ***************************************** LOCKER ***************************************** -->
          @case('locker') {
            <ion-card>
              <ion-card-header>
                <ion-card-title>{{ i18n().locker_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12" size-md="6">
                      <okr-number-input [i18n]="lockerNrI18n()" [value]="lockerNr()" (valueChange)="onFieldChange('lockerNr', $event)" [maxLength]=3 [showHelper]=true [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="lockerNrErrors()" />
                    </ion-col>

                    <ion-col size="12" size-md="6">
                      <okr-number-input [i18n]="keyNrNumI18n()" [value]="keyNr()" (valueChange)="onFieldChange('keyNr', $event)" [maxLength]=5 [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="keyNrErrors()" />
                    </ion-col>
                    <ion-col size="12">
                      <okr-cat-select [category]="subTypes()!" [selectedItemName]="subType()" (selectedItemNameChange)="onFieldChange('subType', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="subTypeErrors()" />
                    </ion-col>
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }

          <!-- ***************************************** KEY ***************************************** -->
          @case('key') {
            <ion-card>
              <ion-card-header>
                <ion-card-title>{{ i18n().key_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12">
                      <okr-text-input [i18n]="keyNrTextI18n()" [value]="keyNr() + ''" (valueChange)="onFieldChange('keyNr', $event)" [maxLength]=20 [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="keyNrErrors()" />
                    </ion-col>
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }

          <!-- ***************************************** PET ***************************************** -->
          @case('pet') {
            <ion-card>
              <ion-card-header>
                <ion-card-title>{{ i18n().pet_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12">
                      <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="nameErrors()" />
                    </ion-col>
                  <ion-col size="12">
                      <okr-cat-select [category]="subTypes()!" [selectedItemName]="subType()" (selectedItemNameChange)="onFieldChange('subType', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="subTypeErrors()" />
                    </ion-col>
                    @if(isShown('color')) {
                      <ion-col size="12" size-md="6">
                        <okr-color [label]="colorLabel()" [hexColor]="hexColor()" (hexColorChange)="onFieldChange('color', $event)" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="hexColorErrors()" />
                      </ion-col>
                    }
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }

          <!-- ***************************************** REAL ESTATE ***************************************** -->
          @case('realestate') {
            <ion-card>
              <ion-card-header>
                <ion-card-title>{{ i18n().realEstate_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12">
                      <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="nameErrors()" />
                    </ion-col>
                    @if(isShown('currentValue')) {
                      <ion-col size="12" size-md="6">
                        <okr-number-input [i18n]="currentValueI18n()" [value]="currentValue()" (valueChange)="onFieldChange('currentValue', $event)" [maxLength]=10 [showHelper]=true [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="currentValueErrors()" />
                      </ion-col>
                    }
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }

          <!-- ***************************************** OTHER RESOURCE ***************************************** -->
          @default {
          <ion-card>
              <ion-card-header>
                <ion-card-title>{{ resourceType() === 'facility' ? i18n().facility_form_title() : i18n().other_form_title() }}</ion-card-title>
              </ion-card-header>
              <ion-card-content class="ion-no-padding">
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row >
                    <ion-col size="12">
                      <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="nameErrors()" />
                    </ion-col>

                    @if(isShown('load')) {
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="loadI18n()" [value]="load()" (valueChange)="onFieldChange('load', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="loadErrors()" />
                      </ion-col>
                    }

                    @if(isShown('currentValue')) {
                      <ion-col size="12" size-md="6">
                        <okr-number-input [i18n]="currentValueI18n()" [value]="currentValue()" (valueChange)="onFieldChange('currentValue', $event)" [maxLength]=10 [showHelper]=true [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="currentValueErrors()" />
                      </ion-col>
                    }
                    @if(isShown('color')) {
                      <ion-col size="12" size-md="6">
                        <okr-color [label]="colorLabel()" [hexColor]="hexColor()" (hexColorChange)="onFieldChange('color', $event)" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="hexColorErrors()" />
                      </ion-col>
                    }
                  </ion-row>
                </ion-grid>
              </ion-card-content>
            </ion-card>
          }
        }

        <!-- one-way + explicit write-back: a two-way binding onto a local copy of 'data'
             never reached formData and never marked the form dirty, so adding or removing a
             property silently did nothing. -->
        @if(isShown('data')) {
          <okr-property-list [properties]="data()" (propertiesChange)="onFieldChange('data', $event)" />
          <okr-error-note [errors]="dataErrors()" />
        }

        @if(isShown('tags') && (hasRole('privileged') || hasRole('resourceAdmin'))) {
          <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
          <!-- A tag error (e.g. too long) invalidates the WHOLE form, which silently hides the
               change-confirmation banner. Without this note there is nothing on screen to explain why. -->
          <okr-error-note [errors]="tagErrors()" />
        }

        @if(isShown('description') && hasRole('resourceAdmin')) {
          <okr-textarea-input variant="card" [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="descriptionErrors()" />
        }
    </form>
  }
  `
})
export class ResourceForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly commentLength = COMMENT_LENGTH;
  // inputs
  public readonly i18n = input.required<ResourceI18n>();
  public formData = model.required<ResourceModel>();
  public currentUser = input<UserModel | undefined>();
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  public readonly allTags = input.required<string>();
  public readonly tenantId = input.required<string>();
  public readonly subTypes = input<CategoryListModel | undefined>();
  public readonly usages = input<CategoryListModel | undefined>();
  public readonly hiddenFields = input<ReadonlySet<string>>(NO_HIDDEN_FIELDS);
  public readonly readOnly = input(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  /** «Boot sperren» — not a model field: the lock is a reservation, the parent stores it on save */
  public locked = model(false);
  public readonly showLock = input(false);

  // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();

  // The suite needs the tenant id and the tags, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: ResourceModel) =>
    resourceValidations(model, this.tenantId(), this.allTags());
  protected readonly resourceForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));

  constructor() { effect(() => this.valid.emit(this.resourceForm().valid())); }

  // validation and errors
  private readonly validationResult = vestErrors(this.resourceForm);
  protected descriptionErrors = computed(() => this.validationResult().getErrors('description'));
  protected tripAlertErrors = computed(() => this.validationResult().getErrors('tripAlert'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected loadErrors = computed(() => this.validationResult().getErrors('load'));
  protected currentValueErrors = computed(() => this.validationResult().getErrors('currentValue'));
  /** the model field is `color`; 'hexColor' is only the name of the input primitive */
  protected hexColorErrors = computed(() => this.validationResult().getErrors('color'));
  protected subTypeErrors = computed(() => this.validationResult().getErrors('subType'));
  protected usageErrors = computed(() => this.validationResult().getErrors('usage'));
  protected keyNrErrors = computed(() => this.validationResult().getErrors('keyNr'));
  protected lockerNrErrors = computed(() => this.validationResult().getErrors('lockerNr'));
  protected errors = computed(() => this.validationResult().getErrors());
  /** tagValidations reports per-item failures as `tags[0]`, so getErrors('tags') alone finds nothing. */
  protected tagErrors = computed(() => Object.entries(this.validationResult().getErrors())
    .filter(([field]) => field === 'tags' || field.startsWith('tags['))
    .flatMap(([, messages]) => messages));

  protected readonly dataErrors = computed(() => this.validationResult().getErrors('data'));

  /** A hidden field with an error stays on screen, so the user can fix what blocks the save. */
  protected isShown(field: string): boolean {
    const errors = field === 'tags' ? this.tagErrors()
      : field === 'color' ? this.hexColorErrors()
      : field === 'data' ? this.dataErrors()
      : this.validationResult().getErrors(field);
    return isFieldShown(field, this.hiddenFields(), errors);
  }

  // fields
  protected readonly name = computed(() => this.formData()?.name ?? DEFAULT_NAME);
  protected readonly resourceType = computed(() => this.formData()?.type ?? '');
  protected readonly subType = computed(() => this.formData()?.subType ?? this.getDefaultType(this.formData().type ?? ''));
  /**
   * `ResourceModel.usage` carries one entry per season; the picker shows the current one.
   * Changing it moves this season AND every later one, leaving earlier ones alone — a boat is
   * re-classed from now on, its history stays what it was (setUsageFromYear).
   */
  protected readonly usage = computed(() => getUsageForYear(this.formData()?.usage, getYear()) || DEFAULT_RBOAT_USAGE);
  protected readonly load = computed(() => this.formData()?.load ?? '');
  protected readonly currentValue = computed(() => this.formData()?.currentValue ?? DEFAULT_PRICE);
  protected readonly hexColor = computed(() => this.formData()?.color ?? '');
  protected readonly keyNr = computed(() => getKeyNr(this.formData()) ?? 0);
  protected readonly lockerNr = computed(() => getLockerNr(this.formData()) ?? 0);
  protected readonly data = computed(() => this.formData()?.data ?? []);
  protected readonly tags = computed(() => this.formData()?.tags ?? DEFAULT_TAGS);
  protected readonly description = computed(() => this.formData()?.description ?? DEFAULT_NOTES);
  protected readonly tripAlert = computed(() => this.formData()?.tripAlert ?? '');
  /** legacy docs have no hasCox */
  protected readonly hasCox = computed(() => this.formData()?.hasCox ?? false);
  /** the checkmark only exists for an 8x; a stale value on another type is ignored (boatHasCox) */
  protected readonly showCox = computed(() => canHaveCox(this.resourceType(), this.subType()));
  protected okey = computed(() => this.formData().okey ?? DEFAULT_NAME);

  protected okeyI18n = computed(() => ({
    name: 'okey',
    label: this.i18n().okey_label(),
    placeholder: this.i18n().okey_placeholder(),
    helper: this.i18n().okey_helper()
  } as TextInputI18n));

  protected nameI18n = computed(() => ({
    name: 'name',
    label: this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper: this.i18n().name_helper()
  } as TextInputI18n));

  protected loadI18n = computed(() => ({
    name: 'load',
    label: this.i18n().load_label(),
    placeholder: this.i18n().load_placeholder(),
    helper: this.i18n().load_helper()
  } as TextInputI18n));

  protected keyNrTextI18n = computed(() => ({
    name: 'keyNr',
    label: this.i18n().keyNr_label(),
    placeholder: this.i18n().keyNr_placeholder(),
    helper: this.i18n().keyNr_helper()
  } as TextInputI18n));

  protected currentValueI18n = computed(() => ({
    name: 'currentValue',
    label: this.i18n().currentValue_label(),
    placeholder: this.i18n().currentValue_placeholder(),
    helper: this.i18n().currentValue_helper()
  } as NumberInputI18n));

  protected lockerNrI18n = computed(() => ({
    name: 'lockerNr',
    label: this.i18n().lockerNr_label(),
    placeholder: this.i18n().lockerNr_placeholder(),
    helper: this.i18n().lockerNr_helper()
  } as NumberInputI18n));

  protected keyNrNumI18n = computed(() => ({
    name: 'keyNr',
    label: this.i18n().keyNr_label(),
    placeholder: this.i18n().keyNr_placeholder(),
    helper: this.i18n().keyNr_helper()
  } as NumberInputI18n));

  protected descriptionI18n = computed(() => ({
    name: 'description', label: this.i18n().description_label(), placeholder: this.i18n().description_placeholder()
  } as TextareaInputI18n));
  protected tripAlertI18n = computed(() => ({
    name: 'tripAlert',
    label: this.i18n().tripAlert_label(),
    placeholder: this.i18n().tripAlert_placeholder(),
    helper: this.i18n().tripAlert_helper()
  } as TextInputI18n));
  protected colorLabel = computed(() => this.i18n().color_label());
  protected hasCoxI18n = computed(() => ({
    name: 'hasCox',
    label: this.i18n().hasCox_label(),
    helper: this.i18n().hasCox_helper()
  } as CheckboxI18n));
  protected lockedI18n = computed(() => ({
    name: 'locked',
    label: this.i18n().locked_label(),
    helper: this.i18n().locked_helper()
  } as CheckboxI18n));

  /******************************* actions *************************************** */
  private getDefaultType(type: string): string {
    switch (type) {
      case 'rboat': return DEFAULT_RBOAT_TYPE;
      case 'car':  return DEFAULT_CAR_TYPE;
      case 'locker': return DEFAULT_GENDER;
      case 'pet': return DEFAULT_PET_TYPE;
      // tbd: define other defaults: boat, realestate, locker,
      default: return DEFAULT_NAME;
    }
  }

  protected onUsageChange(usage: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, usage: setUsageFromYear(vm.usage, getYear(), usage) }));
  }

  /** Unlocking also clears the Logbuch notice — it was the reason for the lock (same as «Sperrung aufheben»). */
  protected onLockedChange(locked: boolean): void {
    this.dirty.emit(true);
    this.locked.set(locked);
    if (!locked) this.formData.update((vm) => ({ ...vm, tripAlert: '' }));
  }

  protected onFieldChange(fieldName: string, fieldValue: string | number | boolean | string[] | BaseProperty[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
