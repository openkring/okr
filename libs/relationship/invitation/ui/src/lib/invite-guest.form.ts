import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { COMMENT_LENGTH } from '@okr/shared-constants';
import { EmailInput, EmailInputI18n, ErrorNote, TextareaInput, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  INVITE_GUEST_EMAIL_LENGTH, INVITE_GUEST_NAME_LENGTH, InviteGuestFormData, InviteGuestI18n, inviteGuestValidations,
} from '@okr/relationship-invitation-util';

/**
 * Wen als Gast einladen: Name, E-Mail-Adresse und ein freiwilliger Satz dazu. Der Gast ist keine
 * Person des Mandanten, deshalb gibt es keine Personenauswahl wie in der Einladung von Personen.
 */
@Component({
  selector: 'okr-invite-guest-form',
  standalone: true,
  imports: [TextInput, EmailInput, TextareaInput, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content>
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="firstNameI18n()" [value]="firstName()" (valueChange)="onFieldChange('firstName', $event)"
                    autocomplete="given-name" [autofocus]="true" [maxLength]="nameLength" [readOnly]="false" />
                  <okr-error-note [errors]="firstNameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="lastNameI18n()" [value]="lastName()" (valueChange)="onFieldChange('lastName', $event)"
                    autocomplete="family-name" [maxLength]="nameLength" [readOnly]="false" />
                  <okr-error-note [errors]="lastNameErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-email [i18n]="emailI18n()" [value]="email()" (valueChange)="onFieldChange('email', $event)"
                    [maxLength]="emailLength" [copyable]="false" [readOnly]="false" />
                  <okr-error-note [errors]="emailErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="messageI18n()" [value]="message()" (valueChange)="onFieldChange('message', $event)"
                    [maxLength]="messageLength" [rows]="3" [showHelper]="true" [readOnly]="false" />
                  <okr-error-note [errors]="messageErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class InviteGuestForm {
  // inputs
  public readonly i18n = input.required<InviteGuestI18n>();
  public formData = model.required<InviteGuestFormData>();
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly inviteForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, inviteGuestValidations as any));

  private readonly validationResult = vestErrors(this.inviteForm);
  protected readonly firstNameErrors = computed(() => this.validationResult().getErrors('firstName'));
  protected readonly lastNameErrors = computed(() => this.validationResult().getErrors('lastName'));
  protected readonly emailErrors = computed(() => this.validationResult().getErrors('email'));
  protected readonly messageErrors = computed(() => this.validationResult().getErrors('message'));

  protected readonly nameLength = INVITE_GUEST_NAME_LENGTH;
  protected readonly emailLength = INVITE_GUEST_EMAIL_LENGTH;
  protected readonly messageLength = COMMENT_LENGTH;

  protected readonly firstName = computed(() => this.formData()?.firstName ?? '');
  protected readonly lastName = computed(() => this.formData()?.lastName ?? '');
  protected readonly email = computed(() => this.formData()?.email ?? '');
  protected readonly message = computed(() => this.formData()?.message ?? '');

  protected readonly firstNameI18n = computed(() => ({
    name: 'firstName', label: this.i18n().first_name_label(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly lastNameI18n = computed(() => ({
    name: 'lastName', label: this.i18n().last_name_label(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly emailI18n = computed(() => ({
    name: 'email', label: this.i18n().email_label(), placeholder: '',
  } as EmailInputI18n));
  protected readonly messageI18n = computed(() => ({
    name: 'message',
    label: this.i18n().invite_message_label(),
    placeholder: this.i18n().invite_message_placeholder(),
    helper: this.i18n().invite_guest_message_helper(),
  } as TextInputI18n));

  constructor() {
    effect(() => this.valid.emit(this.inviteForm().valid()));
  }

  protected onFieldChange(field: keyof InviteGuestFormData, value: string): void {
    this.dirty.emit(true);
    this.formData.update(data => ({ ...data, [field]: value }));
  }
}
