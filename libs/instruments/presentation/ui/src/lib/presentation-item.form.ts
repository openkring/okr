import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { PresentationItem } from '@okr/shared-models';
import { Color, ErrorNote, NumberInput, NumberInputI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { PresentationI18n, presentationItemValidations } from '@okr/instruments-presentation-util';

/** The colour picker needs a concrete hex; '' (theme default) shows as black. */
const DEFAULT_ITEM_HEX = '#000000';
/** kept in step with the range the Vest suite enforces on `rotation` */
const MIN_ROTATION = -360;
const MAX_ROTATION = 360;

/**
 * One canvas item: its text (text, frame title or caption), colour and rotation. Position and size
 * are set by dragging on the canvas and only displayed here. Edits a cloned copy of one item, never
 * the live array, so the live Firestore stream cannot wipe the form. The parent modal saves.
 */
@Component({
  selector: 'okr-presentation-item-form',
  standalone: true,
  imports: [TextareaInput, TextInput, NumberInput, Color, ErrorNote, IonGrid, IonRow, IonCol, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="textI18n()" [value]="text()" (valueChange)="onFieldChange('text', $event)"
                    [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="textErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-color [label]="i18n().itemColor_label()" [hexColor]="colorHex()" (hexColorChange)="onFieldChange('color', $event)"
                    [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="colorErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="rotationI18n()" [value]="rotation()" (valueChange)="onFieldChange('rotation', $event)"
                    [integer]="true" [min]="minRotation" [max]="maxRotation" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="rotationErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="positionI18n()" [value]="position()" [readOnly]="true" [clearInput]="false" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="sizeI18n()" [value]="size()" [readOnly]="true" [clearInput]="false" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class PresentationItemForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  protected readonly minRotation = MIN_ROTATION;
  protected readonly maxRotation = MAX_ROTATION;

  public readonly i18n = input.required<PresentationI18n>();
  public formData = model.required<PresentationItem>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly itemForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, presentationItemValidations as any));

  // per-field errors for the notes under each field, read off the same run as the form's validity
  private readonly validationResult = vestErrors(this.itemForm);
  protected readonly textErrors = computed(() => this.validationResult().getErrors('text'));
  protected readonly colorErrors = computed(() => this.validationResult().getErrors('color'));
  protected readonly rotationErrors = computed(() => this.validationResult().getErrors('rotation'));

  constructor() {
    effect(() => this.valid.emit(this.itemForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly text = computed(() => this.formData()?.text ?? '');
  protected readonly colorHex = computed(() => this.formData()?.color || DEFAULT_ITEM_HEX);
  protected readonly rotation = computed(() => this.formData()?.rotation ?? 0);
  protected readonly position = computed(() => `${Math.round(this.formData()?.x ?? 0)}, ${Math.round(this.formData()?.y ?? 0)}`);
  protected readonly size = computed(() => `${Math.round(this.formData()?.w ?? 0)} × ${Math.round(this.formData()?.h ?? 0)}`);

  protected readonly textI18n = computed((): TextareaInputI18n => ({
    name: 'text',
    label: this.i18n().itemText_label(),
    placeholder: this.i18n().itemText_placeholder(),
  }));

  protected readonly rotationI18n = computed((): NumberInputI18n => ({
    name: 'rotation', label: this.i18n().itemRotation_label(), placeholder: '', helper: '',
  }));

  protected readonly positionI18n = computed((): TextInputI18n => ({
    name: 'position', label: this.i18n().itemPosition_label(), placeholder: '', helper: '',
  }));

  protected readonly sizeI18n = computed((): TextInputI18n => ({
    name: 'size', label: this.i18n().itemSize_label(), placeholder: '', helper: '',
  }));

  protected onFieldChange(fieldName: 'text' | 'color' | 'rotation', fieldValue: string | number): void {
    this.dirty.emit(true);
    this.formData.update((it) => ({ ...it, [fieldName]: fieldValue }));
  }
}
