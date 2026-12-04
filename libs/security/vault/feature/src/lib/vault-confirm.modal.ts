import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { newVaultConfirmFormModel, VAULT_I18N_KEYS, VaultConfirmFormModel, VaultI18n } from '@okr/security-vault-util';
import { VaultConfirmForm } from '@okr/security-vault-ui';

/**
 * Confirms a pending member (§6.2): shows the fingerprint of their keys and, when the keys are new,
 * asks for «Ich habe den Code verglichen». Opened by VaultStore.openConfirmMember (so it never imports
 * the store); dismisses with the VaultConfirmFormModel and role 'confirm'. The store writes the share.
 *
 * Prefilled-valid exception (building-forms): a confirm of known keys needs no input, so the bar shows
 * as soon as the form is valid; «Abbrechen» on it only once something changed.
 */
@Component({
  selector: 'okr-vault-confirm-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, VaultConfirmForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.confirm_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [showCancel]="formDirty()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-vault-confirm-form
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
export class VaultConfirmModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(VAULT_I18N_KEYS) as VaultI18n;

  /** what the dialog shows: name, whether the person has keys, whether the fingerprint must be compared, the fingerprint */
  public readonly model = input<VaultConfirmFormModel>(newVaultConfirmFormModel('', false, false));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal(() => ({ ...this.model() }));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.confirm_save(),
  }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { ...this.formData() }, 'confirm');
  }

  protected onFormDataChange(formData: VaultConfirmFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ ...this.model() });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
