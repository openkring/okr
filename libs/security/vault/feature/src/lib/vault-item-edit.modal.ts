import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { newVaultItemFormModel, VAULT_I18N_KEYS, VaultI18n, VaultItemFormModel, VaultItemPayload } from '@okr/security-vault-util';
import { VaultItemForm } from '@okr/security-vault-ui';

/** A deep copy of the payload as the form's model (no picked file yet). */
function toFormModel(p: VaultItemPayload | undefined): VaultItemFormModel {
  if (!p) return newVaultItemFormModel('login');
  return { ...structuredClone(p), upload: undefined };
}

/**
 * Edits a new or an existing vault item. Opened by VaultStore.editItem (so it never imports the store);
 * dismisses with the VaultItemFormModel — the payload plus a picked `upload` for a document — and role
 * 'confirm'. The store encrypts and saves it; the plaintext never leaves the device unencrypted.
 */
@Component({
  selector: 'okr-vault-item-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, VaultItemForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-vault-item-form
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
export class VaultItemEditModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(VAULT_I18N_KEYS) as VaultI18n;

  public readonly vaultKey = input.required<string>();
  /** the decrypted item, or the empty payload of the chosen type for a new one */
  public readonly payload = input<VaultItemPayload>();

  private readonly isNew = computed(() => !this.payload()?.title);
  protected readonly headerTitle = computed(() => {
    const type = this.payload()?.type ?? 'login';
    const typeLabel = (this.i18n as unknown as Record<string, () => string>)[`type_${type}`]?.() ?? '';
    return `${this.isNew() ? this.i18n.form_newTitle() : this.i18n.form_editTitle()} · ${typeLabel}`;
  });

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal(() => toFormModel(this.payload()));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.save(),
  }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    const d = this.formData();
    const result: VaultItemFormModel = { ...d, title: d.title.trim() };
    await dismissOverlay(this.modalController, result, 'confirm');
  }

  protected onFormDataChange(formData: VaultItemFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(toFormModel(this.payload()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form → clears stale Vest state
  }
}
