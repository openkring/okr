import { afterNextRender, Component, DestroyRef, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonContent, IonIcon, ModalController, Platform, ToastController } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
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

/**
 * Without `videoConferenceJoined` in this time the modal offers the new tab. Only a hint, never a teardown:
 * Jitsi joins only after the camera / microphone prompt is answered, and a slow answer is no broken call.
 */
const JOIN_HINT_AFTER_MS = 30_000;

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
 * the modal. The header action opens the meeting in a new tab by hand.
 *
 * Fallback: on the web a new tab may only open right after a tap, so nothing opens by itself there. When the
 * IFrame API does not load, the camera or microphone is refused, or the call has not started after 30 s, the
 * modal shows a hint with an «In neuem Fenster öffnen» button; a running iframe is never torn down for it.
 * In the native apps (in-app browser, no tap needed) a failed script load opens the meeting there directly.
 */
@Component({
  selector: 'okr-online-meeting-modal',
  standalone: true,
  imports: [Header, SvgIconPipe, IonContent, IonCard, IonCardContent, IonButton, IonIcon],
  styles: [`
    ion-content { --background: var(--okr-call-surface, #000); }
    .call-host { width: 100%; height: 100%; }
    .fallback-hint { position: absolute; top: 8px; left: 8px; right: 8px; z-index: 10; }
    .fallback-hint p { margin: 0 0 8px; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.isOnlineMeeting_label() }" [isModal]="true"
      actionIcon="open" [actionTitle]="i18n.online_open_new_window()" (actionClicked)="openInNewTab()" />
    <ion-content [scrollY]="false">
      @if(showHint()) {
        <ion-card class="fallback-hint">
          <ion-card-content>
            <p>{{ i18n.online_fallback_hint() }}</p>
            <ion-button expand="block" color="primary" (click)="openInNewTab()">
              <ion-icon slot="start" src="{{ 'open' | svgIcon }}" />
              {{ i18n.online_open_new_window() }}
            </ion-button>
          </ion-card-content>
        </ion-card>
      }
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
    online_fallback_hint: CALEVENT_I18N_KEYS.online_fallback_hint,
  });

  public readonly domain = input.required<string>();
  public readonly roomName = input.required<string>();
  public readonly jwt = input.required<string>();

  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private api: JitsiMeetExternalApi | undefined;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** the in-modal «In neuem Fenster öffnen» hint (see the class comment) */
  protected readonly showHint = signal(false);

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
      await this.onScriptError();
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
    this.api.addListener('videoConferenceJoined', () => { this.clearJoinTimer(); this.showHint.set(false); });
    // the browser refused the device inside the iframe: a new tab usually gets its own prompt
    this.api.addListener('cameraError', () => this.showHint.set(true));
    this.api.addListener('micError', () => this.showHint.set(true));
    this.api.addListener('readyToClose', () => void this.close());
    this.api.addListener('videoConferenceLeft', () => void this.close());
    this.joinTimer = setTimeout(() => this.showHint.set(true), JOIN_HINT_AFTER_MS);
  }

  /**
   * By hand (header action or the hint's button): `openInNewTab` runs its `window.open` synchronously, while
   * the tap still counts; only then is the modal closed. A blocked tab keeps the call and shows the hint.
   */
  protected async openInNewTab(): Promise<void> {
    const opened = await this.onlineMeetingService.openInNewTab(this.domain(), this.roomName(), this.jwt());
    if (opened) await this.close();
    else this.showHint.set(true);
  }

  /** No IFrame API: native opens the in-app browser (no tap needed); the web waits for a tap on the hint. */
  private async onScriptError(): Promise<void> {
    if (this.closed) return;
    if (this.onlineMeetingService.isNative()) {
      await this.onlineMeetingService.openInNewTab(this.domain(), this.roomName(), this.jwt());
      await this.close();
      return;
    }
    this.showHint.set(true);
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
