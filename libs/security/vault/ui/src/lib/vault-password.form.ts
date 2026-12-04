import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonLabel, IonRow } from '@ionic/angular';

import { ErrorNote, PasswordInput, PasswordInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { MAX_VAULT_PASSWORD, VaultI18n, VaultPasswordFormModel, vaultPasswordValidations } from '@okr/security-vault-util';

import { VaultStrength } from './vault-strength';

/**
 * «Tresor-Passwort ändern» (spec 1.196 §5.2, §10.1): the new vault password, typed twice, with the strength
 * meter. No submit button: the parent modal saves through its banner.
 */
@Component({
  selector: 'okr-vault-password-form',
  standalone: true,
  imports: [PasswordInput, ErrorNote, VaultStrength, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonItem, IonLabel],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <ion-item lines="none">
                    <ion-label class="ion-text-wrap">{{ i18n().password_text() }}</ion-label>
                  </ion-item>
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-password-input [i18n]="passwordI18n()" [value]="formData().password" (valueChange)="onFieldChange('password', $event)"
                    [maxLength]="maxPassword" [copyable]="false" [showHelper]="false" [autofocus]="true" autocomplete="new-password" />
                  <okr-vault-strength [value]="formData().password" [i18n]="i18n()" />
                  <okr-error-note [errors]="passwordErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-password-input [i18n]="password2I18n()" [value]="formData().password2" (valueChange)="onFieldChange('password2', $event)"
                    [maxLength]="maxPassword" [copyable]="false" [showHelper]="false" autocomplete="new-password" />
                  <okr-error-note [errors]="password2Errors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class VaultPasswordForm {
  public readonly i18n = input.required<VaultI18n>();
  public readonly formData = model.required<VaultPasswordFormModel>();
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly maxPassword = MAX_VAULT_PASSWORD;

  protected readonly passwordForm = form(this.formData, (path) => validateVestTree(path, vaultPasswordValidations));
  private readonly validationResult = vestErrors(this.passwordForm);
  protected readonly passwordErrors = computed(() => (this.formData().password ? this.validationResult().getErrors('password') : []));
  protected readonly password2Errors = computed(() => (this.formData().password2 ? this.validationResult().getErrors('password2') : []));

  constructor() {
    effect(() => this.valid.emit(this.passwordForm().valid()));
  }

  protected readonly passwordI18n = computed(() => ({ name: 'vaultPassword', label: this.i18n().setup_passwordLabel(), placeholder: '' }) as PasswordInputI18n);
  protected readonly password2I18n = computed(() => ({ name: 'vaultPassword2', label: this.i18n().setup_password2Label(), placeholder: '' }) as PasswordInputI18n);

  protected onFieldChange(fieldName: keyof VaultPasswordFormModel, value: string): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, [fieldName]: value }));
  }
}
