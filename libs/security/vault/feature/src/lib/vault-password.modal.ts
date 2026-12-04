import { Component, computed, inject, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { newVaultPasswordFormModel, VAULT_I18N_KEYS, VaultI18n, VaultPasswordFormModel } from '@okr/security-vault-util';
import { VaultPasswordForm } from '@okr/security-vault-ui';

/**
 * «Tresor-Passwort ändern» (spec 1.196 §5.2, §10.1). Opened by VaultStore.openChangePassword (never imports
 * the store); dismisses with the form model and role 'confirm'. The password lives only in this dialog and
 * the store call that re-wraps the account key with it.
 */
@Component({
  selector: 'okr-vault-password-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, VaultPasswordForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.password_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-vault-password-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class VaultPasswordModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(VAULT_I18N_KEYS) as VaultI18n;

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = signal<VaultPasswordFormModel>(newVaultPasswordFormModel());
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.password_save(),
  }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { ...this.formData() }, 'confirm');
  }

  protected onFormDataChange(formData: VaultPasswordFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newVaultPasswordFormModel());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
