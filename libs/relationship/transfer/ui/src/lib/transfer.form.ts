import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonInput, IonItem, IonRow } from '@ionic/angular';
import { DEFAULT_CURRENCY, DEFAULT_LABEL, DEFAULT_LOCALE, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PRICE, DEFAULT_TAGS, DEFAULT_TRANSFER_STATE, DEFAULT_TRANSFER_TYPE, DESCRIPTION_LENGTH, LONG_NAME_LENGTH, NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { AvatarInfo, CategoryListModel, RoleName, TransferModel, UserModel } from '@okr/shared-models';
import { CategorySelect, Chips, DateInput, DateInputI18n, TextareaInput, TextareaInputI18n, NumberInput, NumberInputI18n, TextInput, TextInputI18n , ErrorNote} from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, getTodayStr, hasRole } from '@okr/shared-util-core';

import { Avatars } from '@okr/avatar-ui';
import { getTransferResourceName, transferValidations, TransferI18n } from '@okr/relationship-transfer-util';

@Component({
  selector: 'okr-transfer-form',
  standalone: true,
  imports: [
    ErrorNote,
    DateInput, TextInput, TextareaInput, NumberInput, Avatars, CategorySelect, Chips,
    IonGrid, IonRow, IonCol, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonItem, IonInput, IonButton
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        @if(currentUser(); as currentUser) {
          <!-- subjects -->
          <okr-avatars
            (selectClicked)="selectSubject.emit(true)"
            name="subjects"
            [avatars]="subjects()"
            (avatarsChange)="onFieldChange('subjects', $event)"
            [currentUser]="currentUser"
            [readOnly]="readOnly()"
            [title]="i18n().subject()"
          />

          <!-- objects -->
          <okr-avatars
            (selectClicked)="selectObject.emit(true)"
            name="objects"
            [avatars]="objects()"
            (avatarsChange)="onFieldChange('objects', $event)"
            [currentUser]="currentUser"
            [readOnly]="readOnly()"
            [title]="i18n().object()"
          />

          <ion-card>
            <ion-card-header>
              <ion-card-title>{{ i18n().card_resource() }}</ion-card-title>
            </ion-card-header>
            <ion-card-content>
              <ion-item lines="none">
                <!-- we deliberately use ion-input here, because we do not want to interfere with the vest form update  -->
                <ion-input [value]="resourceName()" (ionChange)="onResourceNameChange($event)" [label]="i18n().resourceNameLabel()" labelPlacement="floating" inputMode="text" type="text" [counter]="true" [maxlength]="nameLength" />
                <ion-button slot="end" fill="clear" (click)="selectResource.emit(true)">{{ i18n().selectResource() }}</ion-button>
              </ion-item>
            </ion-card-content>
          </ion-card>

          <ion-card>
            <ion-card-header>
              <ion-card-title>{{ i18n().card_transfer() }}</ion-card-title>
            </ion-card-header>
            <ion-card-content>
              <ion-grid>
                <ion-row>
                  <ion-col size="12">
                    <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="nameErrors()" />
                  </ion-col>

                  <ion-col size="12" size-md="6">
                    <okr-cat-select [category]="types()!" [selectedItemName]="type()" (selectedItemNameChange)="onFieldChange('type', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="typeErrors()" />
                  </ion-col>

                  @if(type() === 'custom') {
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="labelI18n()" [value]="label()" (valueChange)="onFieldChange('label', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="labelErrors()" />
                  </ion-col>
                  }

                  <ion-col size="12" size-md="6">
                    <okr-cat-select [category]="states()!" [selectedItemName]="state()" (selectedItemNameChange)="onFieldChange('state', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                  </ion-col>

                  <ion-col size="12" size-md="6">
                    <okr-date-input [i18n]="dateOfTransferI18n()" [storeDate]="dateOfTransfer()" (storeDateChange)="onFieldChange('dateOfTransfer', $event)" [locale]="locale()" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="dateOfTransferErrors()" />
                  </ion-col>
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>

          <ion-card>
            <ion-card-header>
              <ion-card-title>{{ i18n().card_fees() }}</ion-card-title>
            </ion-card-header>
            <ion-card-content>
              <ion-grid>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-number-input [i18n]="priceI18n()" [value]="price()" (valueChange)="onFieldChange('price', $event)" [maxLength]="6" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="priceErrors()" />
                  </ion-col>

                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="currencyI18n()" [value]="currency()" (valueChange)="onFieldChange('currency', $event)" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="currencyErrors()" />
                  </ion-col>

                  <ion-col size="12" size-md="6">
                    <okr-cat-select [category]="periodicities()!" [selectedItemName]="periodicity()" (selectedItemNameChange)="onFieldChange('periodicity', $event)" [withAll]="false" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="periodicityErrors()" />
                  </ion-col>
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>

          @if(hasRole('privileged') || hasRole('resourceAdmin')) {
            <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
          } 
          
          @if(hasRole('admin')) {
            <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="notesErrors()" />
          }
        }
      </form>
    }
  `,
})
export class TransferForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  // inputs
  public readonly i18n = input.required<TransferI18n>();
  public readonly formData = model.required<TransferModel>();
  public currentUser = input<UserModel | undefined>();
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  public types = input.required<CategoryListModel>();
  public states = input.required<CategoryListModel>();
  public periodicities = input.required<CategoryListModel>()
  public allTags = input.required<string>();
  public tenantId = input.required<string>();
  public readOnly = input(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly locale = input(DEFAULT_LOCALE);

 // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();
  public selectSubject = output<boolean>();
  public selectObject = output<boolean>();
  public selectResource = output<boolean>();
  public showPersonOutput = output<string>();

  // The suite needs the tenant and tags, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: TransferModel) =>
    transferValidations(model, this.tenantId(), this.allTags());
  protected readonly transferForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));

  // per-field errors for the notes under each field
  private readonly validationResult = vestErrors(this.transferForm);
  protected dateOfTransferErrors = computed(() => this.validationResult().getErrors('dateOfTransfer'));
  protected periodicityErrors = computed(() => this.validationResult().getErrors('periodicity'));
  protected typeErrors = computed(() => this.validationResult().getErrors('type'));
  protected currencyErrors = computed(() => this.validationResult().getErrors('currency'));
  protected labelErrors = computed(() => this.validationResult().getErrors('label'));
  protected notesErrors = computed(() => this.validationResult().getErrors('notes'));
  protected priceErrors = computed(() => this.validationResult().getErrors('price'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));

  // fields
  protected tags = computed(() => this.formData().tags ?? DEFAULT_TAGS);
  protected notes = computed(() => this.formData().notes ?? DEFAULT_NOTES);
  protected name = computed(() => this.formData().name ?? DEFAULT_NAME);

  protected subjects = computed(() => this.formData().subjects ?? []);
  protected objects = computed(() => this.formData().objects ?? []);

  protected dateOfTransfer = computed(() => this.formData().dateOfTransfer ?? getTodayStr());
  protected resourceName = computed(() => getTransferResourceName(this.formData().resource));
  protected type = computed(() => this.formData().type ?? DEFAULT_TRANSFER_TYPE);
  protected state = computed(() => this.formData().state ?? DEFAULT_TRANSFER_STATE);
  protected label = computed(() => this.formData().label ?? DEFAULT_LABEL);
  protected price = computed(() => this.formData().price ?? DEFAULT_PRICE);
  protected currency = computed(() => this.formData().currency ?? DEFAULT_CURRENCY);
  protected periodicity = computed(() => this.formData().periodicity ?? 'yearly');

  protected nameI18n = computed(() => ({
    name:        'name',
    label:       this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper:      this.i18n().name_helper(),
  } as TextInputI18n));

  protected labelI18n = computed(() => ({
    name:        'label',
    label:       this.i18n().label_label(),
    placeholder: this.i18n().label_placeholder(),
    helper:      this.i18n().label_helper(),
  } as TextInputI18n));

  protected currencyI18n = computed(() => ({
    name:        'currency',
    label:       this.i18n().currency_label(),
    placeholder: this.i18n().currency_placeholder(),
    helper:      this.i18n().currency_helper(),
  } as TextInputI18n));

  protected priceI18n = computed(() => ({
    name:        'price',
    label:       this.i18n().price_label(),
    placeholder: this.i18n().price_placeholder(),
    helper:      this.i18n().price_helper(),
  } as NumberInputI18n));

  protected notesI18n = computed(() => ({
    name:        'notes',
    label:       this.i18n().notes_label(),
    placeholder: this.i18n().notes_placeholder(),
  } as TextareaInputI18n));

  protected dateOfTransferI18n = computed(() => ({
    name:        'dateOfTransfer',
    label:       this.i18n().dateOfTransfer_label(),
    placeholder: this.i18n().dateOfTransfer_placeholder(),
    helper:      this.i18n().dateOfTransfer_helper(),
  } as DateInputI18n));

  // passing constants to template
  protected nameLength = NAME_LENGTH;
  
  constructor() {
    effect(() => this.valid.emit(this.transferForm().valid()));
  }

  protected onResourceNameChange($event: Event): void {
    const resourceName = ($event.target as HTMLInputElement).value ?? '';
    this.dirty.emit(true);
    this.formData.update(vm => ({ ...vm, resource: { ...vm.resource, name1: '', name2: resourceName } }));
  }

  /******************************* actions *************************************** */
  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number | AvatarInfo[] | AvatarInfo): void {
    this.dirty.emit(true);
    this.formData.update(vm => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

  protected showPerson(personKey: string): void {
    this.showPersonOutput.emit(personKey);
  }
}
