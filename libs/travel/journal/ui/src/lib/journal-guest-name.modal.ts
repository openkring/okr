import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { JOURNAL_I18N_KEYS, JournalGuestNameFormModel, JournalI18n } from '@okr/travel-journal-util';

import { JournalGuestNameForm } from './journal-guest-name.form';

/** What the name modal hands back: the trimmed email and names, or undefined when it was closed. */
export type JournalGuestName = { email: string; firstName: string; lastName: string } | undefined;

/**
 * Right after the author typed an email in the guest picker (spec 1.232 §5.7): asks for the guest's first and
 * last name; the email is shown read-only. Without an `email` (a guest adds another person, 1.243) it is typed here
 * too. Dismisses `{ email, firstName, lastName }` with role 'confirm'. A form
 * container only (header + change-confirmation + one form); it lives in ui as it touches no store or service.
 */
@Component({
  selector: 'okr-journal-guest-name-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, JournalGuestNameForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() || i18n.people_invite_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      <okr-journal-guest-name-form [formData]="formData()" [emailFixed]="email() !== ''" (formDataChange)="formData.set($event)" [i18n]="i18n"
        [showForm]="showForm()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
    </ion-content>
  `,
})
export class JournalGuestNameModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the guests sheet opens this modal
  protected readonly i18n = inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n;

  /** The email typed in the person picker; '' = it is typed in the form. */
  public readonly email = input('');
  /** Another title than «Gast per E-Mail einladen». */
  public readonly title = input('');

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<JournalGuestNameFormModel>(() => ({ email: this.email(), firstName: '', lastName: '' }));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.people_invite_save() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    const { email, firstName, lastName } = this.formData();
    const result: JournalGuestName = { email: email.trim(), firstName: firstName.trim(), lastName: lastName.trim() };
    await dismissOverlay(this.modalController, result, 'confirm');
  }

  /** Clears the typed names and the form state; the header's close icon leaves without inviting. */
  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ email: this.email(), firstName: '', lastName: '' });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
