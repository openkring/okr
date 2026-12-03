import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent } from '@ionic/angular';

import { ErrorNote, TextareaInput } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { UHU_THANKS_MAX, UhuI18n, uhuThanksValidations } from '@okr/social-uhu-util';

/** The optional note that goes with a thanks. */
export interface UhuThanksFormModel {
  note: string;
}

@Component({
  selector: 'okr-uhu-thanks-form',
  standalone: true,
  imports: [TextareaInput, ErrorNote, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-textarea-input [i18n]="noteI18n()" [value]="note()" (valueChange)="onFieldChange('note', $event)"
              [errors]="noteErrors()" [maxLength]="noteLength" [rows]="3" [readOnly]="isReadOnly()" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuThanksForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuThanksFormModel>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // the suite validates the note itself, so the bridge hands it the field
  private readonly suite = (m: UhuThanksFormModel) => uhuThanksValidations(m.note);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly thanksForm = form(this.formData, (path) => validateVestTree(path, this.suite as any));
  private readonly validationResult = vestErrors(this.thanksForm);

  constructor() {
    effect(() => this.valid.emit(this.thanksForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces */
  protected readonly noteLength = UHU_THANKS_MAX;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly note = computed(() => this.formData()?.note ?? '');
  protected readonly noteErrors = computed(() => this.validationResult().getErrors('note'));
  protected readonly noteI18n = computed(() => ({ name: 'note', label: this.i18n().thanks_note(), placeholder: '' }));

  protected onFieldChange(fieldName: keyof UhuThanksFormModel, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
