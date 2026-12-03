import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { UhuRequestContact } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';

import { UhuContactForm } from './uhu-contact.form';

const newContact = (): UhuRequestContact => ({ helperContact: '', channel: 'email', label: '' });

/** The requester gives the helper an off-platform contact. Dismisses with a `UhuRequestContact` and role 'confirm'. */
@Component({
  selector: 'okr-uhu-contact-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, ChangeConfirmation, UhuContactForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.action_give_contact() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-uhu-contact-form
        [formData]="formData()"
        (formDataChange)="onFormDataChange($event)"
        [i18n]="i18n"
        [showForm]="showForm()"
        (dirty)="formDirty.set($event)"
        (valid)="formValid.set($event)"
      />
    </ion-content>
  `,
})
export class UhuContactModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = signal<UhuRequestContact>(newContact());
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.action_give_contact() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    const c = this.formData();
    await dismissOverlay(this.modalController, { ...c, helperContact: c.helperContact.trim(), label: c.channel === 'external' ? c.label.trim() : '' }, 'confirm');
  }

  protected onFormDataChange(formData: UhuRequestContact): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newContact());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
