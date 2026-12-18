import { Component, computed, inject, input, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ColorIonic } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import {
  newSecurityLockFormModel, SECURITY_EVENT_PAGE_I18N_KEYS, SecurityEventPageI18n, SecurityLockFormModel,
} from '@okr/security-event-util';

import { SecurityLockForm } from './security-lock.form';

/**
 * Confirms locking (`readOnly`) or unlocking the project: says what it does and asks for the reason.
 * Dismisses with `{ reason }` (trimmed) and role 'confirm'.
 */
@Component({
  selector: 'okr-security-lock-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, SecurityLockForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: actionLabel() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [color]="color()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <p class="ion-padding-horizontal">{{ readOnly() ? i18n.lock_lock_confirm() : i18n.lock_unlock_confirm() }}</p>
      @if (formData(); as formData) {
        <okr-security-lock-form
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
export class SecurityLockModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(SECURITY_EVENT_PAGE_I18N_KEYS) as SecurityEventPageI18n;

  /** true = lock the project, false = open it again */
  public readonly readOnly = input.required<boolean>();

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly formData = signal<SecurityLockFormModel>(newSecurityLockFormModel());
  protected readonly showForm = signal(true);

  protected readonly actionLabel = computed(() => this.readOnly() ? this.i18n.lock_lock() : this.i18n.lock_unlock());
  protected readonly color = computed(() => this.readOnly() ? ColorIonic.Danger : ColorIonic.Warning);
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.actionLabel(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { reason: this.formData().lockReason.trim() }, 'confirm');
  }

  protected onFormDataChange(formData: SecurityLockFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newSecurityLockFormModel());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form → clears stale Vest state
  }
}
