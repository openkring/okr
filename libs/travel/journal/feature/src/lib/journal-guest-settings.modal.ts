import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList, IonNote, IonToggle, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { Header, HeaderI18n } from '@okr/shared-ui';
import { CURRENT_APP_VERSION, dismissOverlay } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { JOURNAL_I18N_KEYS, JournalI18n } from '@okr/travel-journal-util';

/** Saves the guest's choice; false when it could not be saved (the caller has told the guest). */
export type SaveGuestNotify = (on: boolean) => Promise<boolean>;

export interface JournalGuestSettings {
  notify: boolean;
  save: SaveGuestNotify;
  /** Asks for another person and invites them. */
  invite: () => Promise<void>;
  /** Asks, then ends the guest's access; whether the guest has left. */
  leave: () => Promise<boolean>;
}

/**
 * The guest's settings (spec 1.243): emails about news of this journal on or off, applied on tap, adding another
 * person, signing off, the notice about the recorded visits (shown only here), and the version of the web app.
 */
@Component({
  selector: 'okr-journal-guest-settings-modal',
  imports: [Header, IonContent, IonItem, IonLabel, IonList, IonNote, IonToggle],
  styles: [`
    ion-toggle p { margin: 4px 0 0; white-space: normal; font-size: 0.85rem; color: var(--ion-color-medium); }
    .notice { font-size: 0.9rem; }
    .version { display: block; text-align: center; }
  `],
  template: `
    <okr-header [i18n]="headerI18n()" [isModal]="true" />
    <ion-content class="ion-padding">
      <ion-list lines="none">
        <ion-item>
          @if (i18n.guest_notify(); as label) {
            <ion-toggle justify="space-between" [checked]="on()" [disabled]="saving()" (ionChange)="toggle($event.detail.checked)">
              <ion-label class="ion-text-wrap">{{ label }}<p>{{ i18n.guest_notify_info() }}</p></ion-label>
            </ion-toggle>
          }
        </ion-item>
        <ion-item button [detail]="false" (click)="invite()()">
          <ion-label color="primary" class="ion-text-wrap">{{ i18n.guest_invite() }}</ion-label>
        </ion-item>
        <ion-item button [detail]="false" (click)="signOff()">
          <ion-label color="danger" class="ion-text-wrap">{{ i18n.guest_leave() }}</ion-label>
        </ion-item>
      </ion-list>
      <p class="notice ion-padding-horizontal">{{ i18n.guest_visit_notice() }}</p>
      <ion-note class="version">{{ versionText() }}</ion-note>
    </ion-content>
  `,
})
export class JournalGuestSettingsModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n;

  public readonly notify = input.required<boolean>();
  public readonly save = input.required<SaveGuestNotify>();
  public readonly invite = input.required<JournalGuestSettings['invite']>();
  public readonly leave = input.required<JournalGuestSettings['leave']>();

  protected readonly on = linkedSignal(() => this.notify());
  protected readonly saving = signal(false);
  protected readonly headerI18n = computed<HeaderI18n>(() => ({ title: this.i18n.guest_settings() }));
  protected readonly versionText = computed(() => fill(this.i18n.guest_version(), { version: CURRENT_APP_VERSION }));

  /** Ionic also reports the change when a failed save sets the toggle back; that one is not a tap. */
  protected async toggle(on: boolean): Promise<void> {
    if (on === this.on() || this.saving()) return;
    this.on.set(on);
    this.saving.set(true);
    const saved = await this.save()(on);
    if (!saved) this.on.set(!on);
    this.saving.set(false);
  }

  protected async signOff(): Promise<void> {
    if (await this.leave()()) await dismissOverlay(this.modalController);
  }
}

export async function openJournalGuestSettings(modalController: ModalController, settings: JournalGuestSettings): Promise<void> {
  const modal = await modalController.create({ component: JournalGuestSettingsModal, componentProps: { ...settings } });
  await modal.present();
}
