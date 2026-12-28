import { computed, inject, Injectable, signal } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { firstValueFrom } from 'rxjs';

import { AI_CONSENT_VERSION } from '@okr/shared-constants';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AiConsent, UserCollection, UserModel } from '@okr/shared-models';
import { aiConsentPatch, DateFormat, getTodayStr, hasAiConsent, needsAiConsent } from '@okr/shared-util-core';

import { AI_CONSENT_I18N_KEYS } from './ai-consent-i18n';
import { AppStore } from './app.store';

/**
 * The consent to send content to Google's AI (Gemini, Cloud Translation), asked once per user and version.
 * Every feature that causes such a call awaits {@link ensure} before it sends anything. The Cloud Functions
 * check the stored answer themselves; this service only makes sure that the question was asked.
 */
@Injectable({ providedIn: 'root' })
export class AiConsentService {
  private readonly appStore = inject(AppStore);
  private readonly firestoreService = inject(FirestoreService);
  private readonly i18nService = inject(I18nService);
  private readonly modalController = inject(ModalController);

  /** The answer just saved, laid over the user it was saved for until the next version of the user streams in. */
  private readonly saved = signal<{ basis: UserModel; user: UserModel } | undefined>(undefined);
  /** One question at a time: parallel callers wait for the same answer. */
  private pending: Promise<boolean> | undefined;

  private readonly user = computed(() => {
    const current = this.appStore.currentUser();
    const saved = this.saved();
    return saved && saved.basis === current ? saved.user : current;
  });

  public readonly granted = computed(() => hasAiConsent(this.user(), AI_CONSENT_VERSION));

  /**
   * True if content may go to Google. A stored answer counts at once, otherwise the question opens.
   * Never rejects: whatever goes wrong counts as «no» for this action.
   */
  public async ensure(): Promise<boolean> {
    const user = this.user();
    if (!user) return false;
    if (!needsAiConsent(user, AI_CONSENT_VERSION)) return this.granted();
    try {
      return await this.ask();
    } catch (error) {
      console.error('AiConsentService.ensure: the question could not be shown', error);
      return false;
    }
  }

  /** Opens the question, also if it was answered before. Closing it leaves the stored answer as it is. */
  public ask(): Promise<boolean> {
    this.pending ??= this.openQuestion().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  /** @returns false if the answer could not be saved (a toast has said so) */
  public async set(consent: Exclude<AiConsent, ''>): Promise<boolean> {
    const user = this.appStore.currentUser();
    if (!user) return false;
    const patch = aiConsentPatch(consent, AI_CONSENT_VERSION, getTodayStr(DateFormat.StoreDate));
    const message = await firstValueFrom(this.i18nService.translate(AI_CONSENT_I18N_KEYS.error));
    // a transaction: offline it fails instead of waiting for the connection
    const written = await this.firestoreService.updateFieldsFromStored<UserModel>(UserCollection, user.okey, () => ({ ...patch }), message);
    if (!written) return false;
    const basis = this.appStore.currentUser();
    if (basis?.okey === user.okey) this.saved.set({ basis, user: { ...basis, ...patch } });
    return true;
  }

  private async openQuestion(): Promise<boolean> {
    // created on the first use: wait until the texts are there
    await firstValueFrom(this.i18nService.translate(AI_CONSENT_I18N_KEYS.title));
    const { AiConsentModal } = await import('./ai-consent.modal');
    const modal = await this.modalController.create({ component: AiConsentModal });
    await modal.present();
    await modal.onDidDismiss();
    return this.granted();
  }
}
