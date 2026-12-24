import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { DEFAULT_NOTES, DESCRIPTION_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { CategoryListModel, InstrumentModel } from '@okr/shared-models';
import { CategorySelect, Checkbox, CheckboxI18n, ErrorNote, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';

import { InstrumentI18n, instrumentValidations, isShared, shareInstrument } from '@okr/instruments-util';

/**
 * Pure form for an instrument's metadata (name, description, who may view it). The board itself is the detail page;
 * this form only names/describes the instrument (create + edit). Signal Forms + Vest, no submit
 * button — the parent modal drives saving.
 */
@Component({
  selector: 'okr-instrument-form',
  standalone: true,
  imports: [
    ErrorNote, TextInput, TextareaInput, Checkbox, CategorySelect, IonGrid, IonRow, IonCol, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-textarea-input variant="card" [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)"
                    [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="descriptionErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="shareI18n()" [checked]="shared()" [toggle]="true" (checkedChange)="onShareChange($event)"
                    [showHelper]="true" [readOnly]="isReadOnly()" />
                </ion-col>
                @if (shared()) {
                  <ion-col size="12">
                    <okr-cat-select [category]="viewRoles()" [selectedItemName]="visibility()" (selectedItemNameChange)="onFieldChange('visibility', $event)"
                      [withAll]="false" [fieldStyle]="true" [label]="i18n().visibility_label()" [readOnly]="isReadOnly()" />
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
export class InstrumentForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  public readonly i18n = input.required<InstrumentI18n>();
  public formData = model.required<InstrumentModel>();
  /** the roles the user may give as `visibility` (`boardRoleOptions(roles, 'view', …)`) */
  public readonly viewRoles = input<CategoryListModel | undefined>();
  public readonly readOnly = input(true);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // The suite needs '', '', which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: InstrumentModel) =>
    instrumentValidations(model, '', '');
  protected readonly instrumentForm = form(this.formData, (path) =>
    validateVestTree(path, this.suiteWithContext as any),
  );


  // per-field Vest errors for the notes under each field. validateVestTree calls the suite
  // with the model alone, so this mirrors exactly what drives the form's validity.
  private readonly validationResult = vestErrors(this.instrumentForm);
  protected descriptionErrors = computed(() => this.validationResult().getErrors('description'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  constructor() {
    effect(() => this.valid.emit(this.instrumentForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly description = computed(() => this.formData()?.description ?? DEFAULT_NOTES);
  protected readonly visibility = computed(() => this.formData()?.visibility ?? '');
  protected readonly shared = computed(() => isShared(this.formData()));

  protected nameI18n = computed(() => ({
    name: 'name',
    label: this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper: this.i18n().name_helper(),
  } as TextInputI18n));

  protected descriptionI18n = computed(() => ({
    name: 'description',
    label: this.i18n().description_label(),
    placeholder: this.i18n().description_placeholder(),
  } as TextareaInputI18n));

  protected shareI18n = computed(() => ({
    name: 'share',
    label: this.i18n().share_label(),
    helper: this.i18n().share_helper(),
  } as CheckboxI18n));

  protected onShareChange(share: boolean): void {
    if (share === this.shared()) return;
    this.dirty.emit(true);
    this.formData.update((vm) => shareInstrument(vm, share, this.viewRoles()));
  }

  protected onFieldChange(fieldName: 'name' | 'description' | 'visibility', fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
