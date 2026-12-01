import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { ChangeConfirmation, Header } from '@okr/shared-ui';
import { InviteGuestFormData, InviteGuestI18n, newInviteGuestFormData } from '@okr/relationship-invitation-util';

import { InviteGuestForm } from './invite-guest.form';

/**
 * Einen Gast per E-Mail zu einem Anlass einladen.
 *
 * Reine Huelle: Kopfzeile, Aenderungsbestaetigung, ein Formular. Verschickt wird im aufrufenden
 * Store (Funktion `inviteGuestByEmail`), der das Ergebnis aus `dismiss` bekommt.
 */
@Component({
  selector: 'okr-invite-guest-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, InviteGuestForm, IonContent],
  template: `
    <okr-header [i18n]="headerI18n()" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()"
        (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-invite-guest-form [formData]="formData" (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n()" [showForm]="showForm()"
          (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      }
    </ion-content>
  `,
})
export class InviteGuestModal {
  private readonly modalController = inject(ModalController);

  // inputs
  public readonly i18n = input.required<InviteGuestI18n>();

  public formData = linkedSignal(() => newInviteGuestFormData());
  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected showForm = signal(true);
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected headerI18n = computed(() => ({
    title: this.i18n().invite_guest_title(),
    shortTitle: this.i18n().invite_guest_short_title(),
  }));
  protected changeConfirmationI18n = computed(() => ({
    cancel: this.i18n().cancel(),
    save: this.i18n().invite_guest_send(),
  }));

  protected onFormDataChange(data: InviteGuestFormData): void {
    this.formData.set(data);
  }

  public async save(): Promise<void> {
    await this.modalController.dismiss(this.formData(), 'confirm');
  }

  /** Reverts to an empty form and forces a fresh one so no stale state survives. */
  public cancel(): void {
    this.formDirty.set(false);
    this.formValid.set(false);
    this.formData.set(newInviteGuestFormData());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
