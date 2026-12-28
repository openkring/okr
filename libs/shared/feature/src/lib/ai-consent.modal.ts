import { Component, DestroyRef, inject, signal } from '@angular/core';
import { IonButton, IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { Header } from '@okr/shared-ui';

import { AI_CONSENT_I18N_KEYS } from './ai-consent-i18n';
import { AiConsentService } from './ai-consent.service';

/**
 * The question behind {@link AiConsentService}: names Google, what is sent and why. Both answers look the same.
 * Closing it stores nothing, so the question returns the next time. Loaded on demand by the service only.
 */
@Component({
  selector: 'okr-ai-consent-modal',
  standalone: true,
  imports: [Header, IonButton, IonContent],
  styles: [`
    .body { padding: 16px; display: flex; flex-direction: column; gap: 12px; max-width: 600px; margin: 0 auto; }
    p, ul { margin: 0; line-height: 1.5; }
    ul { padding-left: 20px; }
    .error { color: var(--ion-color-danger); }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    <ion-content>
      <div class="body">
        <p>{{ i18n.intro() }}</p>
        <ul>
          <li>{{ i18n.item_receipts() }}</li>
          <li>{{ i18n.item_questions() }}</li>
          <li>{{ i18n.item_contracts() }}</li>
          <li>{{ i18n.item_translator() }}</li>
          <li>{{ i18n.item_drafts() }}</li>
        </ul>
        <p>{{ i18n.data() }}</p>
        <p>{{ i18n.choice() }}</p>
        @if (failed()) {
          <p class="error" role="alert">{{ i18n.error() }}</p>
        }
        <ion-button expand="block" [disabled]="busy()" (click)="answer('granted')">{{ i18n.allow() }}</ion-button>
        <ion-button expand="block" [disabled]="busy()" (click)="answer('declined')">{{ i18n.decline() }}</ion-button>
      </div>
    </ion-content>
  `,
})
export class AiConsentModal {
  private readonly modalController = inject(ModalController);
  private readonly aiConsentService = inject(AiConsentService);
  protected readonly i18n = inject(I18nService).translateAll(AI_CONSENT_I18N_KEYS);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);

  private isClosed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.isClosed = true; });
  }

  protected async answer(consent: 'granted' | 'declined'): Promise<void> {
    this.busy.set(true);
    this.failed.set(false);
    const isSaved = await this.aiConsentService.set(consent);
    // closed with the X while saving: dismiss() would close whatever is on top now
    if (this.isClosed) return;
    this.busy.set(false);
    if (isSaved) await this.modalController.dismiss(undefined, consent);
    else this.failed.set(true);
  }
}
