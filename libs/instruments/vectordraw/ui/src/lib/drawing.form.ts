import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { CategoryListModel } from '@okr/shared-models';
import { CategorySelect, ErrorNote, NumberInput, NumberInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { DRAWING_MAX_SIZE, DRAWING_MIN_SIZE, DRAWING_NAME_MAX_LENGTH, DrawingFormData, DrawingI18n, drawingValidations } from '@okr/instruments-vectordraw-util';

/**
 * Name, size and rights of a drawing (spec 1.239 §4.1). The parent (`DrawingEditModal`) saves through its
 * change-confirmation bar; this form only edits `formData` and reports `dirty` / `valid`.
 * The size is fixed once the drawing has content (`sizeReadOnly`): changing it would not resize the drawing.
 */
@Component({
  selector: 'okr-drawing-form',
  standalone: true,
  imports: [TextInput, NumberInput, CategorySelect, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [maxLength]="nameLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="widthI18n()" [value]="width()" (valueChange)="onFieldChange('width', $event)"
                    [integer]="true" [min]="minSize" [max]="maxSize" [readOnly]="isSizeReadOnly()" />
                  <okr-error-note [errors]="widthErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="heightI18n()" [value]="height()" (valueChange)="onFieldChange('height', $event)"
                    [integer]="true" [min]="minSize" [max]="maxSize" [readOnly]="isSizeReadOnly()" />
                  <okr-error-note [errors]="heightErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-cat-select [category]="viewRoles()" [selectedItemName]="roleNeeded()" (selectedItemNameChange)="onFieldChange('roleNeeded', $event)"
                    [withAll]="false" [fieldStyle]="true" [label]="i18n().roleNeeded_label()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="roleNeededErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-cat-select [category]="editRoles()" [selectedItemName]="editRoleNeeded()" (selectedItemNameChange)="onFieldChange('editRoleNeeded', $event)"
                    [withAll]="false" [fieldStyle]="true" [label]="i18n().editRoleNeeded_label()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="editRoleNeededErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class DrawingForm {
  // inputs
  public readonly i18n = input.required<DrawingI18n>();
  public formData = model.required<DrawingFormData>();
  /** the roles the user may give as `roleNeeded` (`drawingRoleOptions(roles, 'view', …)`) */
  public readonly viewRoles = input<CategoryListModel | undefined>();
  /** the roles the user may give as `editRoleNeeded` (`drawingRoleOptions(roles, 'edit', …)`) */
  public readonly editRoles = input<CategoryListModel | undefined>();
  public readonly readOnly = input(true);
  public readonly sizeReadOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly drawingForm = form(this.formData, (path) => validateVestTree(path, drawingValidations as any));
  private readonly validationResult = vestErrors(this.drawingForm);
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly widthErrors = computed(() => this.validationResult().getErrors('width'));
  protected readonly heightErrors = computed(() => this.validationResult().getErrors('height'));
  protected readonly roleNeededErrors = computed(() => this.validationResult().getErrors('roleNeeded'));
  protected readonly editRoleNeededErrors = computed(() => this.validationResult().getErrors('editRoleNeeded'));

  public constructor() {
    effect(() => this.valid.emit(this.drawingForm().valid()));
  }

  /** kept in step with the caps the Vest suite enforces */
  protected readonly nameLength = DRAWING_NAME_MAX_LENGTH;
  protected readonly minSize = DRAWING_MIN_SIZE;
  protected readonly maxSize = DRAWING_MAX_SIZE;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly isSizeReadOnly = computed(() => this.isReadOnly() || coerceBoolean(this.sizeReadOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly width = computed(() => this.formData()?.width ?? 1600);
  protected readonly height = computed(() => this.formData()?.height ?? 900);
  protected readonly roleNeeded = computed(() => this.formData()?.roleNeeded ?? 'registered');
  protected readonly editRoleNeeded = computed(() => this.formData()?.editRoleNeeded ?? 'contentAdmin');

  protected readonly nameI18n = computed(() => ({
    name: 'name', label: this.i18n().name_label(), placeholder: '', helper: this.i18n().name_helper(),
  } as TextInputI18n));
  protected readonly widthI18n = computed(() => ({ name: 'width', label: this.i18n().width_label(), placeholder: '', helper: '' } as NumberInputI18n));
  protected readonly heightI18n = computed(() => ({ name: 'height', label: this.i18n().height_label(), placeholder: '', helper: '' } as NumberInputI18n));

  protected onFieldChange(fieldName: keyof DrawingFormData, fieldValue: string | number): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
