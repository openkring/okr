/**
 * How far an embedded page has got. A browser tells a page very little about a frame of another website, so these are
 * the only problems that can be told apart:
 * - `offline`: the device has no internet connection
 * - `timeout`: the website has not answered in time (it may still do so later)
 * - `refused`: the security rules (CSP) this client runs with do not allow the website, e.g. an outdated app version
 * - `blocked`: the website is not on the embed allowlist, so it is never requested
 * - `external`: the website cannot be framed by the native iOS app (`isFramableInIosApp`), only opened on its own
 */
export type IframeProblem = 'offline' | 'timeout' | 'refused' | 'blocked' | 'external';
export type IframeState = 'loading' | 'loaded' | IframeProblem;
export type IframeEvent = 'load' | 'timeout' | 'refused';

/** how long an embedded page may take before the reader is told that it does not answer */
export const IFRAME_TIMEOUT_MS = 10_000;

/**
 * Allowed hosts that send `frame-ancestors *`. That covers every https page, but not the native iOS app: its pages live at
 * `capacitor://localhost`, and WebKit's `*` matches only http(s), ws(s) and the framed site's own scheme. The refused frame
 * stays white and still fires `load`, so it cannot be detected and is not tried. Android (`https://localhost`) and the web
 * are not affected.
 */
const HOSTS_NOT_FRAMABLE_IN_IOS_APP: readonly string[] = ['www.siscontrol.ch'];

/** whether the native iOS app can show a page of this host in a frame */
export function isFramableInIosApp(host: string): boolean {
  return !HOSTS_NOT_FRAMABLE_IN_IOS_APP.includes(host.toLowerCase());
}

/** The state an embedded page starts in, on opening and on every retry. `framable`: this client can show the website in a frame. */
export function initialIframeState(allowed: boolean, online: boolean, framable = true): IframeState {
  if (!allowed) return 'blocked';
  if (!framable) return 'external';
  return online ? 'loading' : 'offline';
}

/**
 * The state after an event. A late `load` still replaces `timeout`, but never `refused` or `offline`: browsers fire
 * `load` for their own error page, too.
 */
export function nextIframeState(state: IframeState, event: IframeEvent, online: boolean): IframeState {
  switch (event) {
    case 'refused': return state === 'blocked' || state === 'external' ? state : 'refused';
    case 'load':    return state === 'loading' || state === 'timeout' ? 'loaded' : state;
    case 'timeout':
      if (state !== 'loading') return state;
      return online ? 'timeout' : 'offline';
  }
}

/**
 * What a `load` of the frame means, by the address of its document (undefined when it is not readable). A new frame first loads
 * an empty page of our own (`about:blank`), which does not count. A page of another website is never readable, one of the app itself
 * (`own`) always is: when it is not, the browser shows its own error page instead.
 */
export function iframeLoadEvent(documentUrl: string | undefined, own: boolean): IframeEvent | undefined {
  if (documentUrl === undefined) return own ? 'refused' : 'load';
  return own && documentUrl !== '' && documentUrl !== 'about:blank' ? 'load' : undefined;
}

/** the problem of a state, undefined while the page loads or is shown */
export function iframeProblemOf(state: IframeState): IframeProblem | undefined {
  return state === 'loading' || state === 'loaded' ? undefined : state;
}

/** the host of a web address (`www.example.com`), '' when it is not one */
export function iframeHost(url: string | undefined | null): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}
