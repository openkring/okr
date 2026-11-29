import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';

import { OnlineMeetingTokenResponse } from '@okr/shared-util-core';
import { buildOnlineMeetingUrl } from '@okr/calendar-calevent-util';

/**
 * Client side of online meetings (spec 1.184 §7): fetches the join pass from the `getOnlineMeetingToken`
 * callable (App Check enforced, `europe-west6`) and opens the new-tab fallback.
 *
 * Same convention as `CalendarFeedService`: a dynamic `import('firebase/functions')`, so the service is
 * safe to construct during SSR and the functions SDK is not bound into the eager bundle by this file.
 */
@Injectable({ providedIn: 'root' })
export class OnlineMeetingService {
  /**
   * Asks the server for a pass to the event's room. A refusal comes back as `{ ok: false, reason }`;
   * network, App Check or auth errors throw — the caller decides how to show them.
   */
  public async getToken(calEventKey: string): Promise<OnlineMeetingTokenResponse> {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<{ calEventKey: string }, OnlineMeetingTokenResponse>(
      getFunctions(undefined, 'europe-west6'), 'getOnlineMeetingToken');
    return (await fn({ calEventKey })).data;
  }

  /** Native apps open the meeting in the in-app browser, which needs no user tap. */
  public isNative(): boolean {
    return Capacitor.isNativePlatform();
  }

  /**
   * Opens the meeting outside the app: `@capacitor/browser` in the native apps, a new tab on the web.
   * On the web the browser allows the tab only right after a tap, so call this synchronously from the click
   * handler, before any `await` (the `window.open` runs before this method's first `await`).
   * The app tab itself is never navigated away: a blocked tab returns false and the caller offers a button.
   * @returns false when the browser blocked the new tab
   */
  public async openInNewTab(domain: string, roomName: string, jwt: string): Promise<boolean> {
    const url = buildOnlineMeetingUrl(domain, roomName, jwt);
    if (!Capacitor.isNativePlatform()) {
      // 'noopener' makes window.open return null even when it worked, so the block check needs the plain form;
      // the opener link is cut by hand instead.
      const tab = window.open(url, '_blank');
      if (!tab) return false;
      tab.opener = null;
      return true;
    }
    try {
      await Browser.open({ url });
    } catch (err) {
      // iOS rejects while a Safari view is already showing: the meeting is then already open.
      console.warn('OnlineMeetingService.openInNewTab: in-app browser already open', err);
    }
    return true;
  }
}
