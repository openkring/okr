import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { DEFAULT_NOTES, DEFAULT_TAGS, DESCRIPTION_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { PresentationModel, RoleName, UserModel } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, Chips, Color, ErrorNote, NumberInput, NumberInputI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, hasRole } from '@okr/shared-util-core';

import { MAX_DEFAULT_DWELL_MS, MIN_DEFAULT_DWELL_MS, PresentationI18n, presentationValidations } from '@okr/instruments-presentation-util';

/** The colour picker needs a concrete hex; '' (theme default) shows as white. */
const DEFAULT_BACKGROUND_HEX = '#ffffff';

/**
 * The presentation settings (name, publishing, automatic mode, background, tags, description).
 * Items and stops are edited on the canvas and in their own forms. The parent modal saves through
 * the change-confirmation banner — no submit button here. Signal Forms + Vest (`building-forms`).
 */
@Component({
  selector: 'okr-presentation-form',
  standalone: true,
  imports: [
    TextInput, TextareaInput, NumberInput, Checkbox, Color, Chips, ErrorNote,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [maxLength]="shortNameLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="isPublishedI18n()" [checked]="isPublished()" (checkedChange)="onFieldChange('isPublished', $event)"
                    [toggle]="true" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="isPublishedErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="autoAdvanceI18n()" [checked]="autoAdvance()" (checkedChange)="onFieldChange('autoAdvance', $event)"
                    [toggle]="true" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="autoAdvanceErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="loopI18n()" [checked]="loop()" (checkedChange)="onFieldChange('loop', $event)"
                    [toggle]="true" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="loopErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="defaultDwellMsI18n()" [value]="defaultDwellMs()" (valueChange)="onFieldChange('defaultDwellMs', $event)"
                    [integer]="true" [min]="minDwellMs" [max]="maxDwellMs" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="defaultDwellMsErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-color [label]="i18n().background_label()" [hexColor]="backgroundHex()" (hexColorChange)="onFieldChange('background', $event)"
                    [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="backgroundErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        @if (hasRole('contentAdmin')) {
          <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
          <okr-error-note [errors]="tagsErrors()" />
        }
        @if (hasRole('contentAdmin')) {
          <okr-textarea-input variant="card" [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)"
            [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="descriptionErrors()" />
        }
      </form>
    }
  `,
})
export class PresentationForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  /** kept in step with the range the Vest suite enforces on this field */
  protected readonly minDwellMs = MIN_DEFAULT_DWELL_MS;
  protected readonly maxDwellMs = MAX_DEFAULT_DWELL_MS;

  public readonly i18n = input.required<PresentationI18n>();
  public formData = model.required<PresentationModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly tenantId = input('');
  public readonly allTags = input(DEFAULT_TAGS);
  public readonly readOnly = input(true);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // The suite needs the tenant and the tag list, which validateVestTree does not pass — so the
  // bridge calls it through a closure that adds them.
  private readonly suiteWithContext = (m: PresentationModel) => presentationValidations(m, this.tenantId(), this.allTags());
  protected readonly presentationForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));

  // per-field errors for the notes under each field, read off the same run as the form's validity
  private readonly validationResult = vestErrors(this.presentationForm);
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly descriptionErrors = computed(() => this.validationResult().getErrors('description'));
  protected readonly isPublishedErrors = computed(() => this.validationResult().getErrors('isPublished'));
  protected readonly autoAdvanceErrors = computed(() => this.validationResult().getErrors('autoAdvance'));
  protected readonly loopErrors = computed(() => this.validationResult().getErrors('loop'));
  protected readonly defaultDwellMsErrors = computed(() => this.validationResult().getErrors('defaultDwellMs'));
  protected readonly backgroundErrors = computed(() => this.validationResult().getErrors('background'));
  // tagValidations files failures per entry (`tags[0]`), so collect the field and its entries
  protected readonly tagsErrors = computed(() => {
    return Object.entries(this.validationResult().getErrors()).filter(([key]) => key === 'tags' || key.startsWith('tags[')).flatMap(([, errors]) => errors);
  });

  constructor() {
    effect(() => this.valid.emit(this.presentationForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly description = computed(() => this.formData()?.description ?? DEFAULT_NOTES);
  protected readonly isPublished = computed(() => this.formData()?.isPublished === true);
  protected readonly autoAdvance = computed(() => this.formData()?.autoAdvance === true);
  protected readonly loop = computed(() => this.formData()?.loop === true);
  protected readonly defaultDwellMs = computed(() => this.formData()?.defaultDwellMs ?? MIN_DEFAULT_DWELL_MS);
  protected readonly backgroundHex = computed(() => this.formData()?.background || DEFAULT_BACKGROUND_HEX);
  protected readonly tags = computed(() => this.formData()?.tags ?? DEFAULT_TAGS);

  protected readonly nameI18n = computed((): TextInputI18n => ({
    name: 'name',
    label: this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper: this.i18n().name_helper(),
  }));

  protected readonly descriptionI18n = computed((): TextareaInputI18n => ({
    name: 'description',
    label: this.i18n().description_label(),
    placeholder: this.i18n().description_placeholder(),
  }));

  protected readonly isPublishedI18n = computed((): CheckboxI18n => ({
    name: 'isPublished', label: this.i18n().isPublished_label(), helper: this.i18n().isPublished_helper(),
  }));

  protected readonly autoAdvanceI18n = computed((): CheckboxI18n => ({
    name: 'autoAdvance', label: this.i18n().autoAdvance_label(), helper: this.i18n().autoAdvance_helper(),
  }));

  protected readonly loopI18n = computed((): CheckboxI18n => ({
    name: 'loop', label: this.i18n().loop_label(), helper: this.i18n().loop_helper(),
  }));

  protected readonly defaultDwellMsI18n = computed((): NumberInputI18n => ({
    name: 'defaultDwellMs', label: this.i18n().defaultDwellMs_label(), placeholder: '', helper: this.i18n().defaultDwellMs_helper(),
  }));

  protected onFieldChange(fieldName: keyof PresentationModel, fieldValue: string | string[] | number | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => Object.assign(new PresentationModel(vm.tenants[0] ?? ''), vm, { [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
