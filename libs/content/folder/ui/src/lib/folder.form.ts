import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { FolderModel, RoleName, UserModel } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, Chips, ErrorNote, NumberInput, NumberInputI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean, hasRole } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { DEFAULT_NOTES, DEFAULT_TAGS, DESCRIPTION_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';

import { FolderI18n, FOLDER_SORT_ORDER_MAX, FOLDER_SORT_ORDER_MIN, folderValidations, hasPublicFolderTag, isPublicFolderKey, setFolderPublicTag } from '@okr/content-folder-util';

@Component({
  selector: 'okr-folder-form',
  standalone: true,
  imports: [
    ErrorNote,
    TextInput, TextareaInput, Chips, Checkbox, NumberInput,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>

        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="titleI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                    [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="sortOrderI18n()" [value]="sortOrder()" (valueChange)="onSortOrderChange($event)"
                    [integer]="true" [min]="sortOrderMin" [max]="sortOrderMax" [clearInput]="true" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="sortOrderErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="membersMayUploadI18n()" [checked]="membersMayUpload()"
                    (checkedChange)="onBooleanChange('membersMayUpload', $event)"
                    [showHelper]="true" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <!-- Publication is decided at CREATION: it needs the '-public' key suffix, and keys
                   are immutable. On an existing folder the box therefore only stays operable when
                   the key already qualifies (untagging is how a gallery is withdrawn) — otherwise
                   it is read-only, and the helper says why. -->
              @if (hasRole('contentAdmin')) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox [i18n]="isPublicI18n()" [checked]="isPublic()"
                      (checkedChange)="onPublicChange($event)"
                      [showHelper]="true" [readOnly]="isReadOnly() || !canChangePublic()" />
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <!-- guarded, always last -->
        @if (hasRole('contentAdmin')) {
          <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
        }
        @if (hasRole('contentAdmin')) {
          <okr-textarea-input variant="card" [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="descriptionErrors()" />
        }
      </form>
    }
  `
})
export class FolderForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  /** kept in step with the range the Vest suite enforces on sortOrder */
  protected readonly sortOrderMin = FOLDER_SORT_ORDER_MIN;
  protected readonly sortOrderMax = FOLDER_SORT_ORDER_MAX;
  // inputs
  public readonly i18n = input.required<FolderI18n>();
  public formData = model.required<FolderModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly allTags = input(DEFAULT_TAGS);
  public readonly readOnly = input(true);
  public readonly showForm = input(true);
  /** The folder lies inside a website album tree: its name must be a valid page address (folderValidations). */
  public readonly inAlbum = input(false);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // signal form — wraps formData with Vest validation
  // The suite needs '', this.allTags() and inAlbum, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: FolderModel) =>
    folderValidations(model, '', this.allTags(), this.inAlbum());
  protected readonly folderForm = form(this.formData, (path) =>
    validateVestTree(path, this.suiteWithContext as any),
  );


  // per-field Vest errors for the notes under each field. validateVestTree calls the suite
  // with the model alone, so this mirrors exactly what drives the form's validity.
  private readonly validationResult = vestErrors(this.folderForm);
  protected descriptionErrors = computed(() => this.validationResult().getErrors('description'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected sortOrderErrors = computed(() => this.validationResult().getErrors('sortOrder'));
  constructor() {
    effect(() => this.valid.emit(this.folderForm().valid()));
  }

  // computed field accessors
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly title = computed(() => this.formData()?.title ?? '');
  protected readonly description = computed(() => this.formData()?.description ?? DEFAULT_NOTES);
  protected readonly tags = computed(() => this.formData()?.tags ?? DEFAULT_TAGS);
  // legacy folders have no sortOrder — undefined (empty field) is valid and means alphabetical.
  // okr-number-input types its value as number but shows undefined as an empty field (ngModel),
  // and onSortOrderChange maps an emptied field back to «no sortOrder».
  protected readonly sortOrder = computed(() => this.formData()?.sortOrder as number);
  // legacy folders have no membersMayUpload field — coalesce to false
  protected readonly membersMayUpload = computed(() => this.formData()?.membersMayUpload === true);

  /* ---- publication ----
   * There is no `isPublic` FIELD on FolderModel and there deliberately is not one: publication is
   * the pair (key suffix, `public` tag), and the Cloud Function reads exactly that pair. A third
   * representation would be a fourth thing to keep in sync and the one the gate does not read.
   */
  protected readonly isPublic = computed(() => hasPublicFolderTag(this.formData()?.tags ?? ''));
  /** A folder still being created has no key yet — the store derives a qualifying one on save. */
  protected readonly canChangePublic = computed(() => {
    const okey = this.formData()?.okey ?? '';
    return okey.length === 0 || isPublicFolderKey(okey);
  });

  protected nameI18n = computed(() => ({
    name: 'name',
    label: this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper: this.i18n().name_helper()
  } as TextInputI18n));

  protected titleI18n = computed(() => ({
    name: 'title',
    label: this.i18n().title_label(),
    placeholder: this.i18n().title_placeholder(),
    helper: this.i18n().title_helper()
  } as TextInputI18n));

  protected sortOrderI18n = computed(() => ({
    name: 'sortOrder',
    label: this.i18n().sortOrder_label(),
    placeholder: this.i18n().sortOrder_placeholder(),
    helper: this.i18n().sortOrder_helper()
  } as NumberInputI18n));

  protected descriptionI18n = computed(() => ({
    name: 'description',
    label: this.i18n().description_label(),
    placeholder: this.i18n().description_placeholder()
  } as TextareaInputI18n));

  protected membersMayUploadI18n = computed(() => ({
    name: 'membersMayUpload',
    label: this.i18n().membersMayUpload_label(),
    helper: this.i18n().membersMayUpload_helper()
  } as CheckboxI18n));

  protected isPublicI18n = computed(() => ({
    name: 'isPublic',
    label: this.i18n().isPublic_label(),
    helper: this.i18n().isPublic_helper()
  } as CheckboxI18n));

  /** Writes through to `tags`, which is where publication actually lives. */
  protected onPublicChange(isPublic: boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, tags: setFolderPublicTag(vm.tags ?? '', isPublic) }));
  }

  protected onFieldChange(fieldName: string, fieldValue: string | string[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  /** An emptied field removes the key (empty = alphabetical) instead of storing null/undefined. */
  protected onSortOrderChange(value: number | null | undefined): void {
    this.dirty.emit(true);
    this.formData.update((vm) => {
      const { sortOrder: _old, ...rest } = vm;
      return (value === null || value === undefined || Number.isNaN(value))
        ? (rest as FolderModel)
        : ({ ...rest, sortOrder: value } as FolderModel);
    });
  }

  protected onBooleanChange(fieldName: string, fieldValue: boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
