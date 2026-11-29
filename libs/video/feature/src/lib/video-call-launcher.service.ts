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

  /** Opens the call view with the pass (`component` already loaded), or the in-app browser without one. */
  public async openCall(
    origin: JitsiCallOrigin, callId: string, pass: VideoCallPass, component: Type<JitsiCallModal> | undefined,
  ): Promise<void> {
    const { domain, roomName, jwt } = pass;
    if (!component) {
      await openJitsiInNewTab(domain, roomName, jwt);
      return;
    }
    const modal = await this.modalController.create({
      component,
      cssClass: 'modal-fullscreen',
      componentProps: { domain, roomName, jwt, origin, callId },
    });
    await modal.present();
  }

  /** The toast text for a refusal of `startVideoCall`. */
  public refusalKey(reason: VideoCallRefusal): string {
    switch (reason) {
      case 'no-account': return VIDEO_I18N_KEYS.invite_no_account;
      case 'ended': return VIDEO_I18N_KEYS.invite_ended;
      default: return VIDEO_I18N_KEYS.invite_error;
    }
  }

  /**
   * Starts an ad-hoc call and opens the call view. «Verbinde…» shows while the callable runs and the view's chunk
   * loads; a refusal or an error shows a friendly toast and opens nothing.
   */
  public async start(request: StartVideoCallRequest): Promise<void> {
    const loading = await this.showConnecting();
    let pass: (VideoCallPass & { callId: string }) | undefined;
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
      return;
    }
    if (!pass) return;
    try {
      await this.openCall(request.origin, pass.callId, pass, component);
    } catch (err) {
      warn(`VideoCallLauncherService.openCall(${pass.callId}): ${err}`);
      await this.toast(VIDEO_I18N_KEYS.invite_error);
    }
  }
}
