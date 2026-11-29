import { Injectable, inject } from '@angular/core';
import { ModalController, ToastController } from '@ionic/angular';
import { Capacitor } from '@capacitor/core';
import { firstValueFrom } from 'rxjs';

import { I18nService } from '@okr/shared-i18n';
import { showToast } from '@okr/shared-util-angular';
import { fill, getTodayStr, DateFormat, OnlineMeetingTokenResponse, warn } from '@okr/shared-util-core';
import { OnlineMeetingService } from '@okr/calendar-calevent-data-access';
import { JITSI_EMBED_ON_IOS, openJitsiInNewTab } from '@okr/video-data-access';
import { loadJitsiCallModal } from '@okr/video-feature';
import { CALEVENT_I18N_KEYS, formatOnlineMeetingOpensAt, getOnlineMeetingRefusalKey } from '@okr/calendar-calevent-util';

/**
 * «Online teilnehmen» (spec 1.184 §7), shared by the calendar and the meetings list: fetches the pass on
 * click, explains a refusal in a toast, else opens the shared call view (`JitsiCallModal` from `libs/video`,
 * `origin: 'event'`). Small on purpose so a store can import it statically: the call modal comes through its
 * loader and only loads on the first join.
 */
@Injectable({ providedIn: 'root' })
export class OnlineMeetingLauncher {
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly i18nService = inject(I18nService);
  private readonly onlineMeetingService = inject(OnlineMeetingService);
  private pending: Promise<void> | undefined;

  /** One join at a time: a second tap while the pass is being fetched joins the first one. */
  public join(calEventKey: string): Promise<void> {
    this.pending ??= this.run(calEventKey).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async run(calEventKey: string): Promise<void> {
    let res: OnlineMeetingTokenResponse;
    try {
      res = await this.onlineMeetingService.getToken(calEventKey);
    } catch (err) {
      warn(`OnlineMeetingLauncher.join(${calEventKey}): ${err}`);
      await this.toast(CALEVENT_I18N_KEYS.online_join_error);
      return;
    }
    if (!res.ok) {
      const at = res.opensAt ? formatOnlineMeetingOpensAt(res.opensAt, getTodayStr(DateFormat.StoreDateTime)) : { time: '' };
      await this.toast(getOnlineMeetingRefusalKey(res.reason, !!at.date), { time: at.time, date: at.date ?? '' });
      return;
    }
    const { domain, roomName, jwt } = res;
    try {
      if (!JITSI_EMBED_ON_IOS && Capacitor.getPlatform() === 'ios') {
        await openJitsiInNewTab(domain, roomName, jwt);
        return;
      }
      const modal = await this.modalController.create({
        component: await loadJitsiCallModal(),
        cssClass: 'modal-fullscreen',
        componentProps: { domain, roomName, jwt, origin: 'event' },
      });
      await modal.present();
    } catch (err) {
      warn(`OnlineMeetingLauncher.join(${calEventKey}) open: ${err}`);
      await this.toast(CALEVENT_I18N_KEYS.online_join_error);
    }
  }

  /** `translate` waits for the scope: from the meetings list the calendar texts may not be loaded yet. */
  private async toast(key: string, params: Record<string, string> = {}): Promise<void> {
    const text = await firstValueFrom(this.i18nService.translate(key));
    await showToast(this.toastController, fill(text, params));
  }
}
