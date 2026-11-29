import { Component, computed, effect, inject, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonContent, IonNote, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header, TextareaInput, TextareaInputI18n } from '@okr/shared-ui';
import { dismissOverlay, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { INQUIRY_MESSAGE_MAX, inquiryValidations, MARKETPLACE_I18N_KEYS } from '@okr/social-marketplace-util';

import { resolveMarketplaceI18n } from './marketplace-i18n.util';

/**
 * The e-mail inquiry to the poster of a listing (spec 1.183 §11.5): one message field. Dismisses with the message.
 * The modal owns the one field itself (a form component for a single textarea would only forward it); the
 * suite, per-field error note and change-confirmation follow the building-forms rules.
 */
@Component({
  selector: 'okr-inquiry-email-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, TextareaInput, IonContent, IonCard, IonCardContent, IonNote],
  styles: [`.note { display: block; padding: 8px 16px 16px; }`],
  template: `
    <okr-header [i18n]="{ title: i18n().inquiry_title }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <okr-textarea-input [i18n]="messageI18n()" [value]="message()" (valueChange)="onMessageChange($event)"
            [maxLength]="messageLength" [readOnly]="false" [errors]="messageErrors()" />
          <ion-note class="note">{{ i18n().inquiry_note }}</ion-note>
        </ion-card-content>
      </ion-card>
    </ion-content>
  `,
})
export class InquiryEmailModal {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly messageLength = INQUIRY_MESSAGE_MAX;

  private readonly modalController = inject(ModalController);
  private readonly i18nSignals = inject(I18nService).translateAll(MARKETPLACE_I18N_KEYS);
  protected readonly i18n = computed(() => resolveMarketplaceI18n(this.i18nSignals));

  protected readonly message = signal('');
  private readonly messageForm = form(this.message, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, inquiryValidations as any),
  );
  private readonly validationResult = vestErrors(this.messageForm);
  protected readonly messageErrors = computed(() => this.validationResult().getErrors('message'));

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly messageI18n = computed(() => ({ name: 'message', label: this.i18n().inquiry_message, placeholder: '' }) as TextareaInputI18n);
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n().action_cancel, save: this.i18n().inquiry_send }) as ChangeConfirmationI18n);

  constructor() {
    effect(() => this.formValid.set(this.messageForm().valid()));
  }

  protected onMessageChange(text: string): void {
    this.formDirty.set(true);
    this.message.set(text);
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.message().trim(), 'confirm');
  }

  public cancel(): void {
    this.message.set('');
    this.formDirty.set(false);
  }
}
