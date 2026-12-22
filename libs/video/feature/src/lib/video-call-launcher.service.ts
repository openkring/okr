import { inject, Injectable, Type } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { LoadingController, ModalController, ToastController } from '@ionic/angular';
import { firstValueFrom } from 'rxjs';

import { I18nService } from '@okr/shared-i18n';
import { showToast } from '@okr/shared-util-angular';
import { warn } from '@okr/shared-util-core';
import { JITSI_EMBED_ON_IOS, openJitsiInNewTab, VideoCallService } from '@okr/video-data-access';
import { JitsiCallOrigin, StartVideoCallRequest, VIDEO_I18N_KEYS, VideoCallPass, VideoCallRefusal } from '@okr/video-util';

import type { JitsiCallModal } from './jitsi-call.modal';
import { loadJitsiCallModal } from './video.loader';

/** A started ad-hoc call, as far as its opener needs it (the chat's room notices, spec 1.187 §8). */
export type StartedVideoCall = {
  callId: string;
  /** a chat room too big to ring: nobody rang, the room gets the «beitreten» notice */
  ringLimitExceeded: boolean;
  rungKeys: string[];
  /** Resolves when the call view closes; `undefined` when the call opened outside the app (in-app browser). */
  viewClosed: Promise<unknown> | undefined;
};

/**
 * What every opener of an ad-hoc call shares (spec 1.187 §6): the «Verbinde…» overlay, the friendly toast,
 * the call view (or the in-app browser on iOS when embedding is off), and the whole «start a call» path
 * used by the person ActionSheet. The call view is loaded dynamically — callers never import it statically.
 */
@Injectable({ providedIn: 'root' })
export class VideoCallLauncherService {
  private readonly videoCallService = inject(VideoCallService);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly loadingController = inject(LoadingController);
  private readonly i18nService = inject(I18nService);

  /** The loading overlay; `undefined` if it cannot be shown — the caller goes on without it. */
  public async showConnecting(): Promise<HTMLIonLoadingElement | undefined> {
    try {
      const text = await firstValueFrom(this.i18nService.translate(VIDEO_I18N_KEYS.answer_connecting));
      const loading = await this.loadingController.create({ message: text });
      await loading.present();
      return loading;
    } catch (err) {
      warn(`VideoCallLauncherService.showConnecting: ${err}`);
      return undefined;
    }
  }

  /** `translate` waits for the `video/feature` scope, which may not be loaded yet. */
  public async toast(key: string): Promise<void> {
    const text = await firstValueFrom(this.i18nService.translate(key));
    await showToast(this.toastController, text);
  }

  /** The call view's component, or `undefined` where the call opens in the in-app browser instead (iOS, embed off). */
  public async loadCallView(): Promise<Type<JitsiCallModal> | undefined> {
    if (JITSI_EMBED_ON_IOS || Capacitor.getPlatform() !== 'ios') return loadJitsiCallModal();
    return undefined;
  }

  /**
   * Opens the call view with the pass (`component` already loaded), or the in-app browser without one.
   * Returns the presented call view, `undefined` for the in-app browser.
   */
  public async openCall(
    origin: JitsiCallOrigin, callId: string, pass: VideoCallPass, component: Type<JitsiCallModal> | undefined,
  ): Promise<HTMLIonModalElement | undefined> {
    const { domain, roomName, jwt } = pass;
    if (!component) {
      await openJitsiInNewTab(domain, roomName, jwt);
      return undefined;
    }
    const modal = await this.modalController.create({
      component,
      cssClass: 'modal-fullscreen',
      componentProps: { domain, roomName, jwt, origin, callId },
    });
    await modal.present();
    return modal;
  }

  /** The toast text for a refusal of `startVideoCall`. */
  public refusalKey(reason: VideoCallRefusal): string {
    switch (reason) {
      case 'no-account': return VIDEO_I18N_KEYS.invite_no_account;
      case 'ended': return VIDEO_I18N_KEYS.invite_ended;
      case 'busy': return VIDEO_I18N_KEYS.invite_busy;
      default: return VIDEO_I18N_KEYS.invite_error;
    }
  }

  /**
   * Starts an ad-hoc call and opens the call view. «Verbinde…» shows while the callable runs and the view's chunk
   * loads; a refusal or an error shows a friendly toast and opens nothing (`undefined`). Returns the started call
   * once its view is open.
   */
  public async start(request: StartVideoCallRequest): Promise<StartedVideoCall | undefined> {
    const loading = await this.showConnecting();
    let pass: (VideoCallPass & { callId: string; ringLimitExceeded: boolean; rungKeys: string[]; busyKeys?: string[] }) | undefined;
    let failure: string | undefined;
    let component: Type<JitsiCallModal> | undefined;
    try {
      const res = await this.videoCallService.start(request);
      if (!res.ok) {
        failure = this.refusalKey(res.reason);
      } else {
        pass = res;
        component = await this.loadCallView();
      }
    } catch (err) {
      warn(`VideoCallLauncherService.start: ${err}`);
      failure = VIDEO_I18N_KEYS.invite_error;
    } finally {
      await loading?.dismiss().catch(() => undefined);
    }
    if (failure) {
      await this.toast(failure);
      return undefined;
    }
    if (!pass) return undefined;
    const { callId, ringLimitExceeded, rungKeys } = pass;
    try {
      const modal = await this.openCall(request.origin, callId, pass, component);
      // R13: some were in another call and were not rung; the call view is already open behind the toast
      if (pass.busyKeys?.length) void this.toast(VIDEO_I18N_KEYS.invite_busy_some).catch(() => undefined);
      return { callId, ringLimitExceeded, rungKeys, viewClosed: modal?.onDidDismiss() };
    } catch (err) {
      warn(`VideoCallLauncherService.openCall(${callId}): ${err}`);
      await this.toast(VIDEO_I18N_KEYS.invite_error);
      return undefined;
    }
  }
}
