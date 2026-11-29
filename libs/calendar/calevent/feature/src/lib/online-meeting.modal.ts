import { afterNextRender, Component, DestroyRef, ElementRef, inject, input, viewChild } from '@angular/core';
import { IonContent, ModalController, Platform, ToastController } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { JITSI_DOMAIN } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';
import { dismissOverlay, showToast } from '@okr/shared-util-angular';
import { warn } from '@okr/shared-util-core';
import { OnlineMeetingService } from '@okr/calendar-calevent-data-access';
import { CALEVENT_I18N_KEYS } from '@okr/calendar-calevent-util';

/**
 * Embed the call inside the iOS native app (WKWebView)? Set by the go-live check T3 (spec 1.184 §10):
 * false makes the launcher skip this modal on iOS native and open the meeting in the in-app browser.
 */
export const ONLINE_MEETING_EMBED_ON_IOS = true;

/** Without `videoConferenceJoined` in this time the iframe is taken as broken (e.g. camera refused). */
const JOIN_TIMEOUT_MS = 15_000;

/** The minimal slice of the Jitsi IFrame API this modal uses — no @types dependency. */
interface JitsiMeetExternalApi {
  addListener(event: string, listener: (...args: unknown[]) => void): void;
  dispose(): void;
  getIFrame(): HTMLIFrameElement;
}
type JitsiMeetExternalApiCtor = new (domain: string, options: {
  roomName: string;
  jwt: string;
  parentNode: HTMLElement;
  width: string;
  height: string;
  configOverwrite: Record<string, unknown>;
}) => JitsiMeetExternalApi;

let externalApiLoad: Promise<JitsiMeetExternalApiCtor> | undefined;

/**
 * Loads `https://meet.kring.ch/external_api.js` once, through a script tag (never a static import — it is
 * not in any bundle). Later opens reuse the loaded script; a failed load is forgotten so the next one retries.
 */
function loadExternalApi(): Promise<JitsiMeetExternalApiCtor> {
  const existing = (window as unknown as { JitsiMeetExternalAPI?: JitsiMeetExternalApiCtor }).JitsiMeetExternalAPI;
  if (existing) return Promise.resolve(existing);
  externalApiLoad ??= new Promise<JitsiMeetExternalApiCtor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://${JITSI_DOMAIN}/external_api.js`;
    script.async = true;
    script.onload = () => {
      const ctor = (window as unknown as { JitsiMeetExternalAPI?: JitsiMeetExternalApiCtor }).JitsiMeetExternalAPI;
      if (ctor) resolve(ctor); else reject(new Error('JitsiMeetExternalAPI missing after load'));
    };
    script.onerror = () => reject(new Error('external_api.js could not be loaded'));
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    externalApiLoad = undefined;
    document.querySelector(`script[src="https://${JITSI_DOMAIN}/external_api.js"]`)?.remove();
    throw err;
  });
  return externalApiLoad;
}

/**
 * Full-screen Jitsi call (spec 1.184 §7). Closing the modal hangs up (`dispose`); hanging up in Jitsi closes
 * the modal. If the IFrame API does not load or the call does not start within 15 s, the modal closes and
 * the meeting opens in a new tab instead. The header action opens it there by hand.
 */
@Component({
  selector: 'okr-online-meeting-modal',
  standalone: true,
  imports: [Header, IonContent],
  styles: [`
    ion-content { --background: var(--okr-call-surface, #000); }
    .call-host { width: 100%; height: 100%; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.isOnlineMeeting_label() }" [isModal]="true"
      actionIcon="open" [actionTitle]="i18n.online_open_new_window()" (actionClicked)="openInNewTab()" />
    <ion-content [scrollY]="false">
      <div #host class="call-host"></div>
    </ion-content>
  `,
})
export class OnlineMeetingModal {
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly platform = inject(Platform);
  private readonly onlineMeetingService = inject(OnlineMeetingService);
  protected readonly i18n = inject(I18nService).translateAll({
    isOnlineMeeting_label: CALEVENT_I18N_KEYS.isOnlineMeeting_label,
    online_open_new_window: CALEVENT_I18N_KEYS.online_open_new_window,
    online_phone_notice: CALEVENT_I18N_KEYS.online_phone_notice,
  });

  public readonly domain = input.required<string>();
  public readonly roomName = input.required<string>();
  public readonly jwt = input.required<string>();

  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private api: JitsiMeetExternalApi | undefined;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor() {
    afterNextRender(() => void this.start());
    inject(DestroyRef).onDestroy(() => this.hangUp());
  }

  private async start(): Promise<void> {
    // phones can join and watch but not share their screen — Jitsi's own limit (spec §7)
    if (this.platform.is('ios') || this.platform.is('android')) {
      void showToast(this.toastController, this.i18n.online_phone_notice());
    }
    let Api: JitsiMeetExternalApiCtor;
    try {
      Api = await loadExternalApi();
    } catch (err) {
      warn(`OnlineMeetingModal.start: ${err}`);
      await this.fallBackToNewTab();
      return;
    }
    if (this.closed) return;
    this.api = new Api(this.domain(), {
      roomName: this.roomName(),
      jwt: this.jwt(),
      parentNode: this.host().nativeElement,
      width: '100%',
      height: '100%',
      configOverwrite: { prejoinConfig: { enabled: false }, disableInviteFunctions: true },
    });
    this.api.getIFrame().setAttribute('allow', 'camera; microphone; display-capture; fullscreen; autoplay');
    this.api.addListener('videoConferenceJoined', () => this.clearJoinTimer());
    this.api.addListener('readyToClose', () => void this.close());
    this.api.addListener('videoConferenceLeft', () => void this.close());
    this.joinTimer = setTimeout(() => void this.fallBackToNewTab(), JOIN_TIMEOUT_MS);
  }

  protected async openInNewTab(): Promise<void> {
    await this.close();
    await this.onlineMeetingService.openInNewTab(this.domain(), this.roomName(), this.jwt());
  }

  private async fallBackToNewTab(): Promise<void> {
    if (this.closed) return;
    await this.openInNewTab();
  }

  private async close(): Promise<void> {
    if (this.closed) return;
    this.hangUp();
    await dismissOverlay(this.modalController, null, 'cancel');
  }

  private hangUp(): void {
    this.closed = true;
    this.clearJoinTimer();
    const api = this.api;
    this.api = undefined;
    api?.dispose();
  }

  private clearJoinTimer(): void {
    if (this.joinTimer) clearTimeout(this.joinTimer);
    this.joinTimer = undefined;
  }
}
