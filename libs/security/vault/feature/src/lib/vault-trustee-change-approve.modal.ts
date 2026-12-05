import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import {
  newVaultTrusteeChangeApproveFormModel, VAULT_I18N_KEYS, VaultI18n, VaultTrusteeChangeApproveFormModel, VaultTrusteeChangeApproveView,
} from '@okr/security-vault-util';
import { VaultTrusteeChangeApproveForm } from '@okr/security-vault-ui';

/**
 * A current trustee approves a trustee change (§15.2). Opened by VaultStore.openApproveTrusteeChange (never imports
 * the store); dismisses with the form model and role 'confirm' once «Ich habe die neue Liste geprüft» is ticked.
 */
@Component({
  selector: 'okr-vault-trustee-change-approve-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, VaultTrusteeChangeApproveForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.change_approve() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-vault-trustee-change-approve-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [view]="view()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class VaultTrusteeChangeApproveModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(VAULT_I18N_KEYS) as VaultI18n;

  public readonly model = input<VaultTrusteeChangeApproveFormModel>(newVaultTrusteeChangeApproveFormModel());
  public readonly view = input.required<VaultTrusteeChangeApproveView>();

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal(() => ({ ...this.model() }));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.recovery_approveSave(),
  }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { ...this.formData() }, 'confirm');
  }

  protected onFormDataChange(formData: VaultTrusteeChangeApproveFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ ...this.model() });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
