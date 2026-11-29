import {
  APP_BOOTSTRAP_LISTENER, ApplicationRef, ComponentRef, computed, createComponent, effect, EnvironmentInjector, inject,
  Injectable, PLATFORM_ID, Provider, signal, Type, untracked,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Capacitor } from '@capacitor/core';
import { LoadingController, ModalController, ToastController } from '@ionic/angular';
import { firstValueFrom, of, switchMap, tap } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CallModel } from '@okr/shared-models';
import { showToast } from '@okr/shared-util-angular';
import { isBrowser, isKioskOnly, warn } from '@okr/shared-util-core';
import { FeatureStore } from '@okr/tenant-feature';
import { JITSI_EMBED_ON_IOS, openJitsiInNewTab, VideoCallService } from '@okr/video-data-access';
import { isVideoEnabledIn, ringingCallToShow, shouldShowRinging, VIDEO_I18N_KEYS, VideoCallPass } from '@okr/video-util';

import type { JitsiCallModal } from './jitsi-call.modal';
import type { VideoRinging } from './video-ringing';
import { loadJitsiCallModal } from './video.loader';

/** Who listens for ringing calls, in which tenant. */
type Listener = { personKey: string; tenantId: string };

/** One ring of one call for me: a new invitation into the same call is a new ring. */
function ringId(call: CallModel, myKey: string): string {
  return `${call.okey}|${call.invitees?.[myKey]?.invitedAt ?? ''}`;
}

/**
 * The app-level ringing host of ad-hoc video calls (spec 1.187 §6), one per app, for every signed-in member —
 * independent of chat (video works without it). Started by `provideVideoRinging()` in the app config.
 *
 * Listens to the calls that ring for me while I am signed in, the tenant's features are settled, `video` is on
 * (fail-closed) and I am not a kiosk-only account; any of these turning false (sign-out) stops the listener and
 * closes the screen. A call to show mounts `VideoRinging` on `document.body` (dynamic import: the screen and its
 * ring are not in the eager bundle; this service is small). While it is shown, a 1 s clock re-evaluates
 * `ringingCallToShow`, so the screen closes at 45 s even when nobody writes to the call; when the call stops
 * ringing for me (answered on another device, cancelled, missed) it unmounts and the ring stops with it.
 *
 * «Annehmen» → `answerVideoCall(accept)` → the shared call view (`JitsiCallModal`) with the call's origin;
 * a call that is over (`ended`, or `not-participant` when the answer came too late) → «Der Anruf ist vorbei.».
 * «Ablehnen» → `answerVideoCall(decline)`. Both close the screen at the tap, before the call document says so.
 * While answering, «Verbinde…» shows until the call view opens or the refusal toast shows. While a call view is open on
 * this device (`VideoCallService.inCall`, ruling R13) no ringing screen shows; the invitee stays ringing and times out.
 */
@Injectable({ providedIn: 'root' })
export class VideoRingingHostService {
  private readonly appStore = inject(AppStore);
  private readonly featureStore = inject(FeatureStore);
  private readonly videoCallService = inject(VideoCallService);
  private readonly environmentInjector = inject(EnvironmentInjector);
  private readonly appRef = inject(ApplicationRef);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly loadingController = inject(LoadingController);
  private readonly i18nService = inject(I18nService);

  /** The gate (spec 1.187 §6): signed in, features settled, `video` on, not kiosk-only. */
  private readonly listener = computed<Listener | undefined>(() => {
    const user = this.appStore.currentUser();
    if (!this.appStore.fbUser() || !user?.personKey || isKioskOnly(user)) return undefined;
    if (!this.featureStore.settled() || !isVideoEnabledIn(this.appStore.appConfig()?.enabledFeatures)) return undefined;
    const tenantId = this.appStore.tenantId();
    return tenantId ? { personKey: user.personKey, tenantId } : undefined;
  }, { equal: (a, b) => a?.personKey === b?.personKey && a?.tenantId === b?.tenantId });

  /** «now» for `ringingCallToShow`: refreshed on every listener emission, and every second while a call is shown. */
  private readonly now = signal(new Date().toISOString());

  private readonly calls = toSignal(
    toObservable(this.listener).pipe(
      switchMap((l) => l ? this.videoCallService.watchRingingCalls(l.personKey, l.tenantId) : of<CallModel[]>([])),
      tap(() => this.now.set(new Date().toISOString())),
    ),
    { initialValue: [] as CallModel[] });

  /**
   * Rings answered or declined on this device (`ringId`): the screen closes at the tap, not only once the document
   * says so. Per ring, not per call: whoever declined may be rung into the same call again («Person hinzufügen»).
   */
  private readonly handled = signal<ReadonlySet<string>>(new Set());

  private readonly shown = computed(() => {
    const listener = this.listener();
    if (!listener) return undefined;
    const handled = this.handled();
    const me = listener.personKey;
    const call = ringingCallToShow(this.calls().filter((c) => !handled.has(ringId(c, me))), me, this.now());
    return shouldShowRinging(call, this.videoCallService.inCall());
  });
  private readonly shownId = computed(() => this.shown()?.okey);

  private readonly ringingRef = signal<ComponentRef<VideoRinging> | undefined>(undefined);
  /** Bumped on every mount and unmount: a dynamic import that lands after the call stopped ringing mounts nothing. */
  private generation = 0;
  private clock: ReturnType<typeof setInterval> | undefined;

  constructor() {
    // the 1 s clock runs only while something rings
    effect(() => {
      if (this.shownId()) this.startClock();
      else this.stopClock();
    });
    effect(() => {
      const callId = this.shownId();
      untracked(() => callId ? void this.mount(callId) : this.unmount());
    });
    // the caller's name or avatar key may arrive or change while it rings
    effect(() => {
      const call = this.shown();
      const ref = this.ringingRef();
      if (call && ref) ref.setInput('call', call);
    });
  }

  private async mount(callId: string): Promise<void> {
    this.unmount();
    const generation = ++this.generation;
    let ringing: typeof VideoRinging;
    try {
      ringing = (await import('./video-ringing')).VideoRinging;
    } catch (err) {
      warn(`VideoRingingHostService.mount(${callId}): ${err}`);
      return;
    }
    const call = this.shown();
    if (generation !== this.generation || call?.okey !== callId) return;
    const ref = createComponent(ringing, { environmentInjector: this.environmentInjector });
    ref.setInput('call', call);
    ref.instance.accept.subscribe(() => void this.answer(call, true));
    ref.instance.decline.subscribe(() => void this.answer(call, false));
    this.appRef.attachView(ref.hostView);
    document.body.appendChild(ref.location.nativeElement);
    // zoneless: a component created by hand renders only on its first explicit pass
    ref.changeDetectorRef.detectChanges();
    this.ringingRef.set(ref);
  }

  private unmount(): void {
    this.generation++;
    const ref = this.ringingRef();
    if (!ref) return;
    this.ringingRef.set(undefined);
    ref.destroy();   // stops the ring (VideoRinging's DestroyRef)
    (ref.location.nativeElement as HTMLElement).remove();
  }

  private async answer(call: CallModel, accept: boolean): Promise<void> {
    const ring = ringId(call, this.listener()?.personKey ?? '');
    if (this.handled().has(ring)) return;
    this.handled.update((set) => new Set(set).add(ring));
    if (!accept) {
      try {
        await this.videoCallService.answer(call.okey, false);
      } catch (err) {
        warn(`VideoRingingHostService.answer(${call.okey}, false): ${err}`);
        await this.toast(VIDEO_I18N_KEYS.answer_error);
      }
      return;
    }
    // the ringing screen is gone at the tap; «Verbinde…» bridges the answer callable and the call view's chunk
    const loading = await this.showConnecting();
    let pass: VideoCallPass | undefined;
    let failure: string | undefined;
    let modal: Type<JitsiCallModal> | undefined;
    try {
      const res = await this.videoCallService.answer(call.okey, true);
      if (!res.ok) {
        // a late answer while others already talk is no longer a participant: for the callee, too, the call is over
        failure = res.reason === 'ended' || res.reason === 'not-participant'
          ? VIDEO_I18N_KEYS.answer_ended : VIDEO_I18N_KEYS.answer_error;
      } else if ('jwt' in res) {
        pass = res;
        if (JITSI_EMBED_ON_IOS || Capacitor.getPlatform() !== 'ios') modal = await loadJitsiCallModal();
      }
    } catch (err) {
      warn(`VideoRingingHostService.answer(${call.okey}, true): ${err}`);
      failure = VIDEO_I18N_KEYS.answer_error;
    } finally {
      await loading?.dismiss().catch(() => undefined);
    }
    if (failure) {
      await this.toast(failure);
      return;
    }
    if (!pass) return;
    try {
      await this.openCall(call, pass, modal);
    } catch (err) {
      warn(`VideoRingingHostService.openCall(${call.okey}): ${err}`);
      await this.toast(VIDEO_I18N_KEYS.answer_error);
    }
  }

  /** The loading overlay; `undefined` if it cannot be shown — answering goes on without it. */
  private async showConnecting(): Promise<HTMLIonLoadingElement | undefined> {
    try {
      const text = await firstValueFrom(this.i18nService.translate(VIDEO_I18N_KEYS.answer_connecting));
      const loading = await this.loadingController.create({ message: text });
      await loading.present();
      return loading;
    } catch (err) {
      warn(`VideoRingingHostService.showConnecting: ${err}`);
      return undefined;
    }
  }

  /**
   * Same path as the event meetings' launcher: the shared call view (`component` already loaded under «Verbinde…»),
   * or the in-app browser on iOS when embedding is off.
   */
  private async openCall(call: CallModel, pass: VideoCallPass, component: Type<JitsiCallModal> | undefined): Promise<void> {
    const { domain, roomName, jwt } = pass;
    if (!component) {
      await openJitsiInNewTab(domain, roomName, jwt);
      return;
    }
    const modal = await this.modalController.create({
      component,
      cssClass: 'modal-fullscreen',
      componentProps: { domain, roomName, jwt, origin: call.origin, callId: call.okey },
    });
    await modal.present();
  }

  private startClock(): void {
    if (this.clock) return;
    this.clock = setInterval(() => this.now.set(new Date().toISOString()), 1000);
  }

  private stopClock(): void {
    if (this.clock) clearInterval(this.clock);
    this.clock = undefined;
  }

  /** `translate` waits for the `video/feature` scope, which may not be loaded yet when the answer comes back. */
  private async toast(key: string): Promise<void> {
    const text = await firstValueFrom(this.i18nService.translate(key));
    await showToast(this.toastController, text);
  }
}

/**
 * Starts the ringing host after the app has bootstrapped (browser only). The one line every tenant app's
 * `app.config.ts` needs: `provideVideoRinging(),` in its `providers`.
 */
export function provideVideoRinging(): Provider {
  return {
    provide: APP_BOOTSTRAP_LISTENER,
    multi: true,
    useFactory: () => {
      const platformId = inject(PLATFORM_ID);
      const environmentInjector = inject(EnvironmentInjector);
      return () => {
        if (!isBrowser(platformId)) return;
        environmentInjector.get(VideoRingingHostService);
      };
    },
  };
}
