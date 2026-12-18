import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent } from '@ionic/angular';

import { TextareaInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  SECURITY_LOCK_REASON_LENGTH, SecurityLockFormModel, SecurityEventPageI18n, securityLockValidations,
} from '@okr/security-event-util';

/** Why the operator locks or unlocks the project (spec 1.228 §4.9). The parent modal drives saving. */
@Component({
  selector: 'okr-security-lock-form',
  standalone: true,
  imports: [TextareaInput, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-textarea-input [i18n]="reasonI18n()" [value]="reason()"
              (valueChange)="onFieldChange('lockReason', $event)"
              [maxLength]="reasonLength" [rows]="5" [errors]="reasonErrors()" [readOnly]="isReadOnly()" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class SecurityLockForm {
  // inputs
  public readonly i18n = input.required<SecurityEventPageI18n>();
  public formData = model.required<SecurityLockFormModel>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly lockForm = form(this.formData, (path) => validateVestTree(path, securityLockValidations as any));
  private readonly validationResult = vestErrors(this.lockForm);

  constructor() {
    effect(() => this.valid.emit(this.lockForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly reasonLength = SECURITY_LOCK_REASON_LENGTH;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly reason = computed(() => this.formData()?.lockReason ?? '');
  protected readonly reasonErrors = computed(() => this.validationResult().getErrors('lockReason'));
  protected readonly reasonI18n = computed(() => ({
    name: 'lockReason',
    label: this.i18n().lock_reason_label(),
    placeholder: this.i18n().lock_reason_placeholder(),
  } as TextInputI18n));

  protected onFieldChange(fieldName: keyof SecurityLockFormModel, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
