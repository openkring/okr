import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { EMAIL_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { EmailInput, EmailInputI18n, ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { JournalGuestNameFormModel, journalGuestNameSuite, JournalI18n } from '@okr/travel-journal-util';

/**
 * The name of a guest invited by email (spec 1.232 §5.7): the email from the person picker, read-only, or typed
 * here (`emailFixed` false), then first and last name. No submit button: the modal's change-confirmation invites.
 */
@Component({
  selector: 'okr-journal-guest-name-form',
  standalone: true,
  imports: [EmailInput, TextInput, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  @if (emailFixed()) {
                    <okr-text-input [i18n]="emailI18n()" [value]="formData().email" [readOnly]="true" />
                  } @else {
                    <okr-email [i18n]="emailInputI18n()" [value]="formData().email" (valueChange)="onFieldChange('email', $event)"
                      [maxLength]="emailLength" [copyable]="false" [readOnly]="false" autocomplete="off" />
                  }
                  <okr-error-note [errors]="emailErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="firstNameI18n()" [value]="formData().firstName" (valueChange)="onFieldChange('firstName', $event)"
                    [maxLength]="shortNameLength" [autofocus]="emailFixed()" [readOnly]="false" />
                  <okr-error-note [errors]="firstNameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="lastNameI18n()" [value]="formData().lastName" (valueChange)="onFieldChange('lastName', $event)"
                    [maxLength]="shortNameLength" [readOnly]="false" />
                  <okr-error-note [errors]="lastNameErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class JournalGuestNameForm {
  public readonly i18n = input.required<JournalI18n>();
  public formData = model.required<JournalGuestNameFormModel>();
  public readonly showForm = input(true);
  /** The email is given and only shown. */
  public readonly emailFixed = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly nameForm = form(this.formData, (path) => validateVestTree(path, journalGuestNameSuite as any));
  private readonly validationResult = vestErrors(this.nameForm);

  /** kept in step with the cap the Vest suite (and the server) enforce on both names */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly emailLength = EMAIL_LENGTH;

  public constructor() {
    effect(() => this.valid.emit(this.nameForm().valid()));
  }

  protected readonly emailErrors = computed(() => this.validationResult().getErrors('email'));
  protected readonly firstNameErrors = computed(() => this.validationResult().getErrors('firstName'));
  protected readonly lastNameErrors = computed(() => this.validationResult().getErrors('lastName'));
  protected readonly emailI18n = computed(() => ({
    name: 'email', label: this.i18n().people_invite_email(), placeholder: '', helper: this.i18n().people_invite_email_helper(),
  } as TextInputI18n));
  protected readonly emailInputI18n = computed(() => ({ ...this.emailI18n() } as EmailInputI18n));
  protected readonly firstNameI18n = computed(() => ({
    name: 'firstName', label: this.i18n().people_invite_first_name(), placeholder: this.i18n().people_invite_first_name_ph(), helper: '',
  } as TextInputI18n));
  protected readonly lastNameI18n = computed(() => ({
    name: 'lastName', label: this.i18n().people_invite_last_name(), placeholder: this.i18n().people_invite_last_name_ph(), helper: '',
  } as TextInputI18n));

  protected onFieldChange(fieldName: 'email' | 'firstName' | 'lastName', fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
