import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { newVaultRecoveryApproveFormModel, VAULT_I18N_KEYS, VaultI18n, VaultRecoveryApproveFormModel } from '@okr/security-vault-util';
import { VaultRecoveryApproveForm } from '@okr/security-vault-ui';

/**
 * A trustee approves a recovery (§7.2 step 3). Opened by VaultStore.openApproveRecovery (never imports the
 * store); dismisses with the form model and role 'confirm'.
 *
 * Prefilled-valid exception (building-forms): an office vault whose requester has old keys needs no input, so the
 * bar shows as soon as the form is valid; a personal vault is valid only once «Ich habe mit der Person gesprochen»
 * and «Ich habe den Code verglichen» are ticked, a requester with new keys only once the code is compared (I6, F13).
 */
@Component({
  selector: 'okr-vault-recovery-approve-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, VaultRecoveryApproveForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.recovery_approveTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [showCancel]="formDirty()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-vault-recovery-approve-form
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
export class VaultRecoveryApproveModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(VAULT_I18N_KEYS) as VaultI18n;

  public readonly model = input<VaultRecoveryApproveFormModel>(newVaultRecoveryApproveFormModel('', '', '', false));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal(() => ({ ...this.model() }));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.recovery_approveSave(),
  }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { ...this.formData() }, 'confirm');
  }

  protected onFormDataChange(formData: VaultRecoveryApproveFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ ...this.model() });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
