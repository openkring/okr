import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';

import { JITSI_DOMAIN } from '@okr/shared-constants';
import { buildJitsiUrl } from '@okr/video-util';

/**
 * Embed the call inside the iOS native app (WKWebView)? Set by the go-live check T3 (spec 1.184 §10):
 * false makes the launchers skip the call modal on iOS native and open the call in the in-app browser.
 */
export const JITSI_EMBED_ON_IOS = true;

/** The minimal slice of the Jitsi IFrame API the call modal uses — no @types dependency. */
export interface JitsiMeetExternalApi {
  addListener(event: string, listener: (...args: unknown[]) => void): void;
  dispose(): void;
  getIFrame(): HTMLIFrameElement;
}

export type JitsiMeetExternalApiCtor = new (domain: string, options: {
  roomName: string;
  jwt: string;
  parentNode: HTMLElement;
  width: string;
  height: string;
  configOverwrite: Record<string, unknown>;
}) => JitsiMeetExternalApi;

const EXTERNAL_API_SRC = `https://${JITSI_DOMAIN}/external_api.js`;

let externalApiLoad: Promise<JitsiMeetExternalApiCtor> | undefined;

/**
 * Loads `https://meet.kring.ch/external_api.js` once, through a script tag (never a static import — it is
 * not in any bundle). Later opens reuse the loaded script; a failed load is forgotten so the next one retries.
 */
export function loadJitsiExternalApi(): Promise<JitsiMeetExternalApiCtor> {
  const existing = (window as unknown as { JitsiMeetExternalAPI?: JitsiMeetExternalApiCtor }).JitsiMeetExternalAPI;
  if (existing) return Promise.resolve(existing);
  externalApiLoad ??= new Promise<JitsiMeetExternalApiCtor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = EXTERNAL_API_SRC;
    script.async = true;
    script.onload = () => {
      const ctor = (window as unknown as { JitsiMeetExternalAPI?: JitsiMeetExternalApiCtor }).JitsiMeetExternalAPI;
      if (ctor) resolve(ctor); else reject(new Error('JitsiMeetExternalAPI missing after load'));
    };
    script.onerror = () => reject(new Error('external_api.js could not be loaded'));
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    externalApiLoad = undefined;
    document.querySelector(`script[src="${EXTERNAL_API_SRC}"]`)?.remove();
    throw err;
  });
  return externalApiLoad;
}

/** Native apps open the call in the in-app browser, which needs no user tap. */
export function isJitsiNative(): boolean {
  return Capacitor.isNativePlatform();
}

/**
 * Opens the call outside the app: `@capacitor/browser` in the native apps, a new tab on the web.
 * On the web the browser allows the tab only right after a tap, so call this synchronously from the click
 * handler, before any `await` (the `window.open` runs before this function's first `await`).
 * The app tab itself is never navigated away: a blocked tab returns false and the caller offers a button.
 * @returns false when the browser blocked the new tab
 */
export async function openJitsiInNewTab(domain: string, roomName: string, jwt: string): Promise<boolean> {
  const url = buildJitsiUrl(domain, roomName, jwt);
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
    // iOS rejects while a Safari view is already showing: the call is then already open.
    console.warn('openJitsiInNewTab: in-app browser already open', err);
  }
  return true;
}
