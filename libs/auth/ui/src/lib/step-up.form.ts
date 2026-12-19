import { Component, computed, effect, input, model, output, signal } from '@angular/core';
import { form } from '@angular/forms/signals';

import { PASSWORD_MAX_LENGTH } from '@okr/shared-constants';
import { ErrorNote, PasswordInput, PasswordInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';

import { AuthI18n, StepUpCredentials, stepUpValidations } from '@okr/auth-util';

/** The password field of the step-up dialog (spec 1.228). Enter submits. */
@Component({
  selector: 'okr-step-up-form',
  standalone: true,
  imports: [PasswordInput, ErrorNote],
  template: `
    <form novalidate (submit)="onSubmit($event)">
      <okr-password-input
        [i18n]="passwordI18n()"
        [value]="formData().password"
        (valueChange)="onFieldChange('password', $event)"
        [maxLength]="passwordMaxLength"
        [copyable]="false"
        [autofocus]="autofocus()"
        autocomplete="current-password"
      />
      <okr-error-note [errors]="passwordErrors()" />
    </form>
  `,
})
export class StepUpForm {
  // inputs
  public readonly i18n = input.required<AuthI18n>();
  public readonly formData = model.required<StepUpCredentials>();
  public readonly autofocus = input(false);

  // outputs
  public readonly valid = output<boolean>();
  public readonly submitted = output<void>();

  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly passwordMaxLength = PASSWORD_MAX_LENGTH;
  protected readonly passwordI18n = computed(() => ({
    name: 'password',
    label: this.i18n().password_label(),
    placeholder: this.i18n().password_placeholder(),
  } as PasswordInputI18n));

  protected readonly stepUpForm = form(this.formData, (path) => validateVestTree(path, stepUpValidations));
  private readonly validationResult = vestErrors(this.stepUpForm);
  /** the empty field of a dialog that just opened is no mistake */
  private readonly touched = signal(false);
  protected readonly passwordErrors = computed(() => this.touched() ? this.validationResult().getErrors('password') : []);

  constructor() {
    effect(() => this.valid.emit(this.stepUpForm().valid()));
  }

  protected onFieldChange(fieldName: keyof StepUpCredentials, fieldValue: string): void {
    this.touched.set(true);
    this.formData.update((data) => ({ ...data, [fieldName]: fieldValue }));
  }

  protected onSubmit(event: Event): void {
    event.preventDefault(); // never a page load with the password
    if (this.stepUpForm().valid()) this.submitted.emit();
  }
}
