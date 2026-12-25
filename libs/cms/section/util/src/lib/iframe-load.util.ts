/**
 * How far an embedded page has got. A browser tells a page very little about a frame of another website, so these are
 * the only problems that can be told apart:
 * - `offline`: the device has no internet connection
 * - `timeout`: the website has not answered in time (it may still do so later)
 * - `refused`: the security rules (CSP) this client runs with do not allow the website, e.g. an outdated app version
 * - `blocked`: the website is not on the embed allowlist, so it is never requested
 */
export type IframeProblem = 'offline' | 'timeout' | 'refused' | 'blocked';
export type IframeState = 'loading' | 'loaded' | IframeProblem;
export type IframeEvent = 'load' | 'timeout' | 'refused';

/** how long an embedded page may take before the reader is told that it does not answer */
export const IFRAME_TIMEOUT_MS = 10_000;

/** The state an embedded page starts in, on opening and on every retry. */
export function initialIframeState(allowed: boolean, online: boolean): IframeState {
  if (!allowed) return 'blocked';
  return online ? 'loading' : 'offline';
}

/**
 * The state after an event. A late `load` still replaces `timeout`, but never `refused` or `offline`: browsers fire
 * `load` for their own error page, too.
 */
export function nextIframeState(state: IframeState, event: IframeEvent, online: boolean): IframeState {
  switch (event) {
    case 'refused': return state === 'blocked' ? state : 'refused';
    case 'load':    return state === 'loading' || state === 'timeout' ? 'loaded' : state;
    case 'timeout':
      if (state !== 'loading') return state;
      return online ? 'timeout' : 'offline';
  }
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
