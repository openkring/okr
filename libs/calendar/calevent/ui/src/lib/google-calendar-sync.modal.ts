import { Component, computed, inject, input, OnInit, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Capacitor } from '@capacitor/core';
import {
  AlertController, IonButton, IonContent, IonItem, IonLabel, IonList, IonNote, IonSpinner, IonText,
  ModalController, ToastController,
} from '@ionic/angular';
import { of } from 'rxjs';

import { I18nService } from '@okr/shared-i18n';
import { Header } from '@okr/shared-ui';
import { confirm, resourceParams, showToast } from '@okr/shared-util-angular';

import { CalendarSyncService } from '@okr/calendar-calevent-data-access';
import {
  formatGoogleSyncedAt, GOOGLE_SYNC_I18N_KEYS, GoogleSyncI18n, googleSyncErrorCode, googleSyncView,
} from '@okr/calendar-calevent-util';

type Busy = '' | 'connecting' | 'syncing' | 'leaving';

/**
 * «Kalender synchronisieren» (spec 1.244): connect the member's Google account, show the state of the
 * connection, sync now and disconnect. No store and no form: nothing is edited here. The state comes live
 * from the member's own `calendar-syncs` doc, every change goes through the `calendarSync` callable.
 */
@Component({
  selector: 'okr-google-calendar-sync-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonItem, IonLabel, IonNote, IonText, IonButton, IonSpinner],
  styles: [`
    .sheet { max-width: 640px; margin: 0 auto; padding: 24px 24px 32px; font-size: 15px; line-height: 1.5; }
    ul { padding-inline-start: 20px; }
    h2 { margin: 24px 0 8px; font-size: 15px; font-weight: 600; }
    ion-button { margin-top: 16px; }
    .busy { display: flex; align-items: center; gap: 12px; margin-top: 16px; }
    .hint {
      margin-top: 16px;
      padding: 14px 16px;
      background: var(--ion-color-light);
      border-radius: 8px;
      font-size: 13px;
      color: var(--ion-color-medium-shade);
    }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    <ion-content>
      <div class="sheet">
        @if (syncResource.isLoading()) {
          <div class="busy"><ion-spinner name="dots" /></div>
        } @else if (view() === 'disconnected') {
          <p>{{ i18n.intro() }}</p>
          <h2>{{ i18n.data_title() }}</h2>
          <ul>
            <li>{{ i18n.data_events() }}</li>
            <li>{{ i18n.data_organisers() }}</li>
            <li>{{ i18n.data_comments() }}</li>
          </ul>
          <p class="hint">{{ i18n.private_account() }}</p>
          @if (native) {
            <p class="hint">{{ i18n.native_hint() }}</p>
          } @else {
            <ion-button expand="block" [disabled]="busy() !== ''" (click)="connect()">{{ i18n.connect() }}</ion-button>
          }
        } @else {
          <ion-list lines="full">
            <ion-item>
              <ion-label>{{ i18n.account() }}</ion-label>
              <ion-note slot="end">{{ sync()?.accountEmail }}</ion-note>
            </ion-item>
            <ion-item>
              <ion-label>{{ i18n.last_sync() }}</ion-label>
              <ion-note slot="end">{{ syncedAt() || i18n.never() }}</ion-note>
            </ion-item>
            <ion-item>
              <ion-label>{{ i18n.status() }}</ion-label>
              <ion-text slot="end" [color]="view() === 'active' ? 'success' : 'danger'">{{ statusLabel() }}</ion-text>
            </ion-item>
          </ion-list>
          @if (errorLabel()) {
            <p class="hint">{{ errorLabel() }}</p>
          }

          @if (view() === 'revoked') {
            <p class="hint">{{ i18n.revoked_hint() }}</p>
            @if (native) {
              <p class="hint">{{ i18n.native_hint() }}</p>
            } @else {
              <ion-button expand="block" [disabled]="busy() !== ''" (click)="connect()">{{ i18n.reconnect() }}</ion-button>
            }
          } @else {
            <ion-button expand="block" [disabled]="busy() !== ''" (click)="syncNow()">{{ i18n.sync_now() }}</ion-button>
          }
          <ion-button expand="block" fill="clear" color="danger" [disabled]="busy() !== ''" (click)="disconnect()">{{ i18n.disconnect() }}</ion-button>

          <p class="hint">{{ i18n.answer_hint() }}</p>
          <h2>{{ i18n.apple_title() }}</h2>
          <p>{{ i18n.apple_account() }}</p>
          <p>{{ i18n.apple_select() }}</p>
          <h2>{{ i18n.outlook_title() }}</h2>
          <p>{{ i18n.outlook_text() }}</p>
        }

        @if (busy() === 'connecting' || busy() === 'syncing') {
          <div class="busy">
            <ion-spinner name="dots" />
            <span>{{ busy() === 'connecting' ? i18n.connecting() : i18n.syncing() }}</span>
          </div>
        }
      </div>
    </ion-content>
  `,
})
export class GoogleCalendarSyncModal implements OnInit {
  private readonly i18nService = inject(I18nService);
  protected readonly i18n = this.i18nService.translateAll(GOOGLE_SYNC_I18N_KEYS) as GoogleSyncI18n;
  private readonly calendarSyncService = inject(CalendarSyncService);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);

  /** '<uid>_<tenantId>' of the signed-in member. */
  public readonly syncId = input.required<string>();
  /** The one-time grant of the OAuth return; '' when opened from the menu. */
  public readonly grant = input('');

  /** The server only accepts web origins for the OAuth return: the native shell cannot connect. */
  protected readonly native = Capacitor.isNativePlatform();
  protected readonly busy = signal<Busy>('');

  protected readonly syncResource = rxResource({
    params: resourceParams(() => this.syncId()),
    stream: ({ params: syncId }) => syncId ? this.calendarSyncService.read(syncId) : of(undefined),
  });
  protected readonly sync = computed(() => this.syncResource.value());
  protected readonly view = computed(() => googleSyncView(this.sync()));
  protected readonly syncedAt = computed(() => formatGoogleSyncedAt(this.sync()?.syncedAt));
  protected readonly statusLabel = computed(() => {
    switch (this.view()) {
      case 'error': return this.i18n.status_error();
      case 'revoked': return this.i18n.status_revoked();
      default: return this.i18n.status_active();
    }
  });
  protected readonly errorLabel = computed(() => {
    const error = this.sync()?.error;
    return error ? this.i18n[`error_${googleSyncErrorCode(error)}`]() : '';
  });

  public ngOnInit(): void {
    if (this.grant()) void this.finishConnect();
  }

  private async finishConnect(): Promise<void> {
    await this.run('connecting', async () => {
      await this.calendarSyncService.connectFinish(this.grant());
      await showToast(this.toastController, this.i18n.connected());
    });
  }

  /** Leaves the app for Google's consent page; the OAuth callback brings the browser back to the calendar. */
  protected async connect(): Promise<void> {
    await this.run('leaving', async () => {
      const { url } = await this.calendarSyncService.connectStart(globalThis.location.origin);
      globalThis.location.assign(url);
    });
  }

  protected async syncNow(): Promise<void> {
    await this.run('syncing', async () => {
      await this.calendarSyncService.syncNow();
      await showToast(this.toastController, this.i18n.synced());
    });
  }

  protected async disconnect(): Promise<void> {
    const confirmed = await confirm(this.alertController, this.i18n.disconnect_confirm(), this.i18n.ok(), this.i18n.cancel(), true);
    if (!confirmed) return;
    await this.run('leaving', async () => {
      await this.calendarSyncService.disconnect();
      await showToast(this.toastController, this.i18n.disconnected());
    });
  }

  /** One call at a time; a refusal or failure becomes a friendly toast. */
  private async run(busy: Busy, action: () => Promise<void>): Promise<void> {
    this.busy.set(busy);
    try {
      await action();
    } catch (err) {
      const code = googleSyncErrorCode(err);
      console.warn(`GoogleCalendarSyncModal: ${busy} failed (${code})`);
      await showToast(this.toastController, this.i18n[`error_${code}`]());
    } finally {
      this.busy.set('');
    }
  }
}

/** Opens the sync modal: from the calendar menu, and on the return from Google with the grant. */
export async function showGoogleCalendarSync(modalController: ModalController, options: { syncId: string; grant?: string }): Promise<void> {
  const modal = await modalController.create({
    component: GoogleCalendarSyncModal,
    componentProps: { syncId: options.syncId, grant: options.grant ?? '' },
  });
  await modal.present();
  await modal.onDidDismiss();
}
