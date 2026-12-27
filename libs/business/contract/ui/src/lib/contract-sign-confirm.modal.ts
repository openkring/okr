import { Component, computed, inject, input } from '@angular/core';
import { IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonNote, ModalController } from '@ionic/angular';

import { CONTRACT_I18N_KEYS, ContractI18n, SendForSignatureResponse } from '@okr/business-contract-util';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

/**
 * The last look before a contract is sent for signature (spec 1.246): who gets the email, and the file itself.
 * Loaded only when it is needed, so it is not part of the public API of this lib.
 */
@Component({
  selector: 'okr-contract-sign-confirm-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, SvgIconPipe, IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonNote],
  styles: [`
    .intro { display: block; padding: 16px; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.sign_send() }" [isModal]="true" />
    <okr-change-confirmation [i18n]="confirmationI18n()" (saveClicked)="close('confirm')" (cancelClicked)="close('cancel')" />
    <ion-content class="ion-no-padding">
      <ion-note class="intro">{{ i18n.sign_intro() }}</ion-note>
      <ion-list lines="inset">
        @for (signer of signers(); track signer.email) {
          <ion-item>
            <ion-icon slot="start" src="{{ 'email' | svgIcon }}" />
            <ion-label class="ion-text-wrap">
              <h2>{{ signer.name }}</h2>
              <p>{{ signer.email }}</p>
              <p>{{ signer.side === 'ours' ? i18n.sign_ours() : i18n.sign_theirs() }}</p>
            </ion-label>
          </ion-item>
        }
      </ion-list>
      @if (url(); as link) {
        <ion-button class="ion-margin-start" fill="clear" [href]="link" target="_blank" rel="noopener">
          <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
          {{ i18n.sign_document() }}
        </ion-button>
      }
    </ion-content>
  `,
})
export class ContractSignConfirmModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(CONTRACT_I18N_KEYS) as ContractI18n;

  public readonly signers = input.required<SendForSignatureResponse['signers']>();
  /** the exact file that is sent */
  public readonly url = input<string | undefined>();

  protected readonly confirmationI18n = computed<ChangeConfirmationI18n>(() => ({ cancel: this.i18n.cancel(), save: this.i18n.sign_confirm() }));

  protected async close(role: 'confirm' | 'cancel'): Promise<void> {
    await dismissOverlay(this.modalController, undefined, role);
  }
}
