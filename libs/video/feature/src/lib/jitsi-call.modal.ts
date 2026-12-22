import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { IonButton, IonCard, IonCardContent, IonContent, IonIcon, ModalController, Platform, ToastController } from '@ionic/angular';
import { of, switchMap } from 'rxjs';

import { AppStore, PersonSelectModal, PersonSelectResult } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { dismissOverlay, showToast } from '@okr/shared-util-angular';
import { warn } from '@okr/shared-util-core';
import {
  isJitsiNative, JitsiMeetExternalApi, JitsiMeetExternalApiCtor, loadJitsiExternalApi, openJitsiInNewTab, VideoCallService,
} from '@okr/video-data-access';
import {
  InviteeStatus, inviteeStatus, JITSI_NO_DEEP_LINKING, JitsiCallOrigin, nobodyAnswered, VIDEO_I18N_KEYS, VideoCallRefusal,
} from '@okr/video-util';

/**
 * Without `videoConferenceJoined` in this time the modal offers the new tab. Only a hint, never a teardown:
 * Jitsi joins only after the camera / microphone prompt is answered, and a slow answer is no broken call.
 */
const JOIN_HINT_AFTER_MS = 30_000;

/** One row of the status strip: an invitee other than the viewer and the caller. */
type StripRow = { key: string; name: string; status: InviteeStatus; label: string };

/**
 * Full-screen Jitsi call, shared by event meetings (spec 1.184 §7, `origin: 'event'`) and ad-hoc calls
 * (spec 1.187 §6–§7, `origin: 'person' | 'chat'` with a `callId`). Closing the modal hangs up (`dispose`);
 * hanging up in Jitsi closes the modal. The header action opens the call in a new tab by hand.
 *
 * Fallback: on the web a new tab may only open right after a tap, so nothing opens by itself there. When the
 * IFrame API does not load, the camera or microphone is refused, or the call has not started after 30 s, the
 * modal shows a hint with an «In neuem Fenster öffnen» button; a running iframe is never torn down for it.
 * In the native apps (in-app browser, no tap needed) a failed script load opens the call there directly.
 *
 * Ad-hoc calls only: a status strip per invitee («klingelt…», «ist dabei», «abgelehnt», «keine Antwort»,
 * live from the call document), «Person hinzufügen», and «Auflegen» once nobody answered. Closing the modal
 * calls `leaveVideoCall`; moving the call to a new tab does not — whoever continues there is still in it.
 */
@Component({
  selector: 'okr-jitsi-call-modal',
  standalone: true,
  imports: [Header, SvgIconPipe, IonContent, IonCard, IonCardContent, IonButton, IonIcon],
  styles: [`
    ion-content { --background: var(--okr-call-surface, #000); }
    .call-layout { display: flex; flex-direction: column; width: 100%; height: 100%; }
    .call-host { flex: 1 1 auto; min-height: 0; width: 100%; }
    .fallback-hint { position: absolute; top: 8px; left: 8px; right: 8px; z-index: 10; }
    .fallback-hint p { margin: 0 0 8px; }
    .call-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 4px 8px; color: #fff; font-size: 0.9em; }
    .invitee-status { opacity: 0.75; }
    .invitee.joined .invitee-status { color: var(--ion-color-success); opacity: 1; }
    .invitee.declined .invitee-status, .invitee.noAnswer .invitee-status { color: var(--ion-color-danger-tint); opacity: 1; }
  `],
  template: `
    <okr-header [i18n]="{ title: isAdHoc() ? i18n.title_call() : i18n.title_event() }" [isModal]="true"
      actionIcon="open" [actionTitle]="i18n.open_new_window()" (actionClicked)="openInNewTab()" />
    <ion-content [scrollY]="false">
      @if(showHint()) {
        <ion-card class="fallback-hint">
          <ion-card-content>
            <p>{{ isAdHoc() ? i18n.fallback_hint_call() : i18n.fallback_hint() }}</p>
            <ion-button expand="block" color="primary" (click)="openInNewTab()">
              <ion-icon slot="start" src="{{ 'open' | svgIcon }}" />
              {{ i18n.open_new_window() }}
            </ion-button>
          </ion-card-content>
        </ion-card>
      }
      <div class="call-layout">
        @if(isAdHoc()) {
          <div class="call-strip">
            @for(row of strip(); track row.key) {
              <span class="invitee" [class]="row.status">{{ row.name }} <span class="invitee-status">{{ row.label }}</span></span>
            }
            @if(nobodyAnswered()) {
              <span>{{ i18n.nobody_answered() }}</span>
              <ion-button size="small" color="danger" (click)="close()">
                <ion-icon slot="start" src="{{ 'close' | svgIcon }}" />
                {{ i18n.hang_up() }}
              </ion-button>
            }
            <ion-button size="small" color="light" [disabled]="inviting()" (click)="addPerson()">
              <ion-icon slot="start" src="{{ 'person-add' | svgIcon }}" />
              {{ i18n.person_add() }}
            </ion-button>
          </div>
        }
        <div #host class="call-host"></div>
      </div>
    </ion-content>
  `,
})
export class JitsiCallModal {
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly platform = inject(Platform);
  private readonly appStore = inject(AppStore);
  private readonly videoCallService = inject(VideoCallService);
  protected readonly i18n = inject(I18nService).translateAll(VIDEO_I18N_KEYS);

  public readonly domain = input.required<string>();
  public readonly roomName = input.required<string>();
  public readonly jwt = input.required<string>();
  public readonly origin = input<JitsiCallOrigin>('event');
  /** The call document of an ad-hoc call; unset for event meetings. */
  public readonly callId = input<string | undefined>(undefined);

  /** Event meetings have no call document and no «Person hinzufügen» (spec 1.187 §7). */
  protected readonly isAdHoc = computed(() => this.origin() !== 'event' && !!this.callId());

  private readonly call = toSignal(
    toObservable(computed(() => this.isAdHoc() ? this.callId() : undefined)).pipe(
      switchMap((id) => id ? this.videoCallService.watchCall(id) : of(undefined))),
    { initialValue: undefined });

  /** Ticks every second during an ad-hoc call, so «klingelt…» turns into «keine Antwort» on time. */
  private readonly now = signal(new Date().toISOString());

  protected readonly strip = computed<StripRow[]>(() => {
    const call = this.call();
    if (!call) return [];
    const me = this.appStore.currentUser()?.personKey ?? '';
    const now = this.now();
    return Object.entries(call.invitees ?? {})
      .filter(([key]) => key !== me && key !== call.callerKey)
      .map(([key, invitee]) => {
        const status = inviteeStatus(invitee, now);
        return { key, name: invitee.name, status, label: this.statusLabel(status) };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  /** Caller only: everybody rung declined or did not answer — the strip says so and offers «Auflegen» (spec 1.187 §6). */
  protected readonly nobodyAnswered = computed(() => {
    const call = this.call();
    return !!call && nobodyAnswered(call, this.appStore.currentUser()?.personKey ?? '', this.now());
  });

  protected readonly inviting = signal(false);

  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private api: JitsiMeetExternalApi | undefined;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private clock: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  /** the in-modal «In neuem Fenster öffnen» hint (see the class comment) */
  protected readonly showHint = signal(false);

  constructor() {
    // no ringing screen over an open call view (ruling R13); released once, in hangUp()
    this.videoCallService.callViewOpened();
    afterNextRender(() => void this.start());
    inject(DestroyRef).onDestroy(() => this.hangUp(true));
  }

  private async start(): Promise<void> {
    if (this.isAdHoc()) this.clock = setInterval(() => this.now.set(new Date().toISOString()), 1000);
    // phones can join and watch but not share their screen — Jitsi's own limit (spec 1.184 §7)
    if (this.platform.is('ios') || this.platform.is('android')) {
      void showToast(this.toastController, this.i18n.phone_notice());
    }
    let Api: JitsiMeetExternalApiCtor;
    try {
      Api = await loadJitsiExternalApi();
    } catch (err) {
      warn(`JitsiCallModal.start: ${err}`);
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
      // no «open in the Jitsi app / continue in the browser» page on phones: the call runs right here
      configOverwrite: { prejoinConfig: { enabled: false }, disableInviteFunctions: true, ...JITSI_NO_DEEP_LINKING },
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
   * By hand (header action or the hint's button): `openJitsiInNewTab` runs its `window.open` synchronously,
   * while the tap still counts; only then is the modal closed. A blocked tab keeps the call and shows the hint.
   * The call goes on in the new tab, so this close does not leave the call.
   */
  protected async openInNewTab(): Promise<void> {
    const opened = await openJitsiInNewTab(this.domain(), this.roomName(), this.jwt());
    if (opened) await this.close(false);
    else this.showHint.set(true);
  }

  /**
   * «Person hinzufügen»: the shared person picker (several at once, account holders of this tenant first,
   * nobody already ringing or in the call), then `inviteToVideoCall`. The server refuses persons without an
   * account; a refusal or an error is explained in a toast.
   */
  protected async addPerson(): Promise<void> {
    const callId = this.callId();
    const currentUser = this.appStore.currentUser();
    if (!callId || !currentUser || this.inviting()) return;
    const present = Object.entries(this.call()?.invitees ?? {})
      .filter(([, inv]) => inv.state === 'ringing' || inv.state === 'accepted')
      .map(([key]) => key);
    const modal = await this.modalController.create({
      component: PersonSelectModal,
      cssClass: ['modal-narrow', 'modal-fixed-height'],
      componentProps: {
        selectedTag: '', currentUser, multiple: true,
        accountsFirst: this.appStore.tenantId(),
        excludeKeys: [...new Set([...present, currentUser.personKey].filter(Boolean))],
      },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<PersonSelectResult>();
    if (role !== 'confirm' || !data) return;
    const keys = data.kind === 'multi' ? data.persons.map((p) => p.okey)
      : data.kind === 'predefined' ? [data.person.okey] : [];
    if (keys.length === 0) return;

    this.inviting.set(true);
    try {
      const res = await this.videoCallService.invite(callId, keys);
      if (!res.ok) await showToast(this.toastController, this.refusalText(res.reason));
      else if (res.busyKeys?.length) await showToast(this.toastController, this.i18n.invite_busy_some());
    } catch (err) {
      warn(`JitsiCallModal.addPerson(${callId}): ${err}`);
      await showToast(this.toastController, this.i18n.invite_error());
    } finally {
      this.inviting.set(false);
    }
  }

  /** No IFrame API: native opens the in-app browser (no tap needed); the web waits for a tap on the hint. */
  private async onScriptError(): Promise<void> {
    if (this.closed) return;
    if (isJitsiNative()) {
      await openJitsiInNewTab(this.domain(), this.roomName(), this.jwt());
      await this.close(false);
      return;
    }
    this.showHint.set(true);
  }

  /** @param leave false when the call goes on outside the modal (new tab, in-app browser) */
  protected async close(leave = true): Promise<void> {
    if (this.closed) return;
    this.hangUp(leave);
    await dismissOverlay(this.modalController, null, 'cancel');
  }

  /** Runs once: a later call (the modal's destroy after `close(false)`) must not leave the call after all. */
  private hangUp(leave: boolean): void {
    if (this.closed) return;
    this.closed = true;
    this.videoCallService.callViewClosed();
    this.clearJoinTimer();
    if (this.clock) clearInterval(this.clock);
    this.clock = undefined;
    const api = this.api;
    this.api = undefined;
    api?.dispose();
    const callId = this.callId();
    if (leave && callId && this.origin() !== 'event') {
      this.videoCallService.leave(callId).catch((err: unknown) => warn(`JitsiCallModal.leave(${callId}): ${err}`));
    }
  }

  private clearJoinTimer(): void {
    if (this.joinTimer) clearTimeout(this.joinTimer);
    this.joinTimer = undefined;
  }

  private statusLabel(status: InviteeStatus): string {
    switch (status) {
      case 'ringing': return this.i18n.status_ringing();
      case 'joined': return this.i18n.status_joined();
      case 'declined': return this.i18n.status_declined();
      case 'left': return this.i18n.status_left();
      default: return this.i18n.status_noAnswer();
    }
  }

  private refusalText(reason: VideoCallRefusal): string {
    switch (reason) {
      case 'no-account': return this.i18n.invite_no_account();
      case 'ended': return this.i18n.invite_ended();
      case 'busy': return this.i18n.invite_busy();
      default: return this.i18n.invite_error();
    }
  }
}
