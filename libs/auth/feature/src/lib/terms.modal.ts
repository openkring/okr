import { Component, inject, input, signal } from '@angular/core';
import { IonButton, IonContent, ModalController } from '@ionic/angular';

import { AuthService } from '@okr/auth-data-access';
import { TERMS_I18N_KEYS } from '@okr/auth-util';
import { TERMS_OF_USE_VERSION, KRING_TERMS_URL } from '@okr/shared-constants';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { UserCollection, UserModel } from '@okr/shared-models';
import { Header, LegalLinks } from '@okr/shared-ui';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { acceptTermsPatch } from '@okr/user-util';

/**
 * Acceptance of the terms of use (App Store 1.2): shown by the terms gate, closes only by
 * accepting or signing out. Dismisses with role 'accepted' or 'declined'.
 */
@Component({
  selector: 'okr-terms-modal',
  standalone: true,
  imports: [Header, LegalLinks, IonButton, IonContent],
  styles: [`
    .body { padding: 16px; display: flex; flex-direction: column; gap: 12px; max-width: 600px; margin: 0 auto; }
    p { margin: 0; line-height: 1.5; }
    .error { color: var(--ion-color-danger); }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.terms_title() }" [isModal]="true" [showCloseButton]="false" />
    <ion-content>
      <div class="body">
        <p>{{ i18n.terms_intro() }}</p>
        <p>{{ i18n.terms_rules() }}</p>
        <a [href]="termsUrl" target="_blank" rel="noopener">{{ i18n.legal_terms() }}</a>
        @if (failed()) {
          <p class="error" role="alert">{{ i18n.terms_error() }}</p>
        }
        <ion-button expand="block" [disabled]="busy()" (click)="accept()">{{ i18n.terms_accept() }}</ion-button>
        <ion-button expand="block" fill="clear" color="medium" [disabled]="busy()" (click)="decline()">{{ i18n.terms_decline() }}</ion-button>
      </div>
      <okr-legal-links [i18n]="{ privacy: i18n.legal_privacy(), terms: i18n.legal_terms(), imprint: i18n.legal_imprint() }" />
    </ion-content>
  `,
})
export class TermsModal {
  public readonly user = input.required<UserModel>();

  private readonly modalController = inject(ModalController);
  private readonly firestoreService = inject(FirestoreService);
  private readonly authService = inject(AuthService);
  protected readonly i18n = inject(I18nService).translateAll(TERMS_I18N_KEYS);
  protected readonly termsUrl = KRING_TERMS_URL;
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);

  protected async accept(): Promise<void> {
    this.busy.set(true);
    this.failed.set(false);
    const patch = acceptTermsPatch(TERMS_OF_USE_VERSION, getTodayStr(DateFormat.StoreDate));
    const key = await this.firestoreService.updateFields(UserCollection, this.user().okey, patch, this.i18n.terms_error());
    this.busy.set(false);
    if (key) await this.modalController.dismiss(undefined, 'accepted');
    else this.failed.set(true);
  }

  protected async decline(): Promise<void> {
    this.busy.set(true);
    const loggedOut = await this.authService.logout(this.user());
    this.busy.set(false);
    if (loggedOut) await this.modalController.dismiss(undefined, 'declined');
  }
}
