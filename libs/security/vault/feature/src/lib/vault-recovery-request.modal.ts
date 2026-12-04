import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { newVaultRecoveryRequestFormModel, VAULT_I18N_KEYS, VaultI18n, VaultRecoveryRequestFormModel } from '@okr/security-vault-util';
import { VaultRecoveryRequestForm, VaultRecoveryVaultOption } from '@okr/security-vault-ui';

/**
 * «Tresor wiederherstellen» (§7.2 step 1): a trustee picks the vault and who gets access again. Opened by
 * VaultStore.openRequestRecovery (so it never imports the store); dismisses with the form model and role
 * 'confirm'. The store checks the target and writes the request.
 */
@Component({
  selector: 'okr-vault-recovery-request-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, VaultRecoveryRequestForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.recovery_requestTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-vault-recovery-request-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [vaults]="vaults()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class VaultRecoveryRequestModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(VAULT_I18N_KEYS) as VaultI18n;

  public readonly model = input<VaultRecoveryRequestFormModel>(newVaultRecoveryRequestFormModel());
  /** the tenant's vaults with the persons each may go back to */
  public readonly vaults = input<VaultRecoveryVaultOption[]>([]);

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal(() => ({ ...this.model() }));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.recovery_requestSave(),
  }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { ...this.formData() }, 'confirm');
  }

  protected onFormDataChange(formData: VaultRecoveryRequestFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ ...this.model() });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
