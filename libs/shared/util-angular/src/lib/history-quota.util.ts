import { NavigationStart, Router } from '@angular/router';

/**
 * WebKit allows 100 `history.pushState()` / `replaceState()` calls per 10 seconds and throws a SecurityError after
 * that. The budget belongs to the main frame, so an embedded page spends the app's: the Panomax webcam of the bkg
 * Schiffscockpit calls `replaceState` on every mouse move of a pan, and the next tap on a button of our page did
 * nothing (KRING-1N). No other browser throws here with this message.
 */
const HISTORY_QUOTA_RE = /history\.(pushState|replaceState)\(\) more than \d+ times/i;

/** How often to ask whether the browser accepts history calls again. */
export const HISTORY_QUOTA_PROBE_MS = 500;

/** Give up after this long: WebKit's window is 10 s, and it opened before the refused navigation. */
export const HISTORY_QUOTA_MAX_WAIT_MS = 12_000;

/** True when the browser refused a history call because the page (its frames included) made too many of them. */
export function isHistoryQuotaError(error: unknown): boolean {
  return HISTORY_QUOTA_RE.test((error as { message?: string } | null | undefined)?.message ?? '');
}

/** One harmless history call: the current entry replaced by itself. False while the browser still refuses. */
function isHistoryAccepted(): boolean {
  try {
    globalThis.history.replaceState(globalThis.history.state, '');
    return true;
  } catch (error) {
    // any other refusal is not ours to wait for: let the navigation run and report it
    return !isHistoryQuotaError(error);
  }
}

/**
 * Makes the router repeat a navigation that failed on WebKit's history budget as soon as the browser accepts history
 * calls again. The caller's promise stays pending until then, so nobody sees an error.
 *
 * It wraps `navigateByUrl` because that is the one place that sees the failure: `navigate()`, `routerLink` and Ionic's
 * NavController all end there, and the router emits no public `NavigationError` for it (its rollback calls
 * `replaceState`, which the browser refuses as well, before the event is passed on).
 *
 * A navigation started in the meantime wins: the waiting one resolves to `false`, like any superseded navigation.
 * Call once, at app start.
 */
export function installHistoryQuotaRetry(router: Router): void {
  const navigate = router.navigateByUrl.bind(router);
  let started = 0;
  router.events.subscribe((event) => { if (event instanceof NavigationStart) started++; });

  router.navigateByUrl = async (...args: Parameters<Router['navigateByUrl']>): Promise<boolean> => {
    try {
      return await navigate(...args);
    } catch (error) {
      if (!isHistoryQuotaError(error)) throw error;
      const startedBefore = started;
      for (let waited = 0; waited < HISTORY_QUOTA_MAX_WAIT_MS; waited += HISTORY_QUOTA_PROBE_MS) {
        await new Promise((resolve) => setTimeout(resolve, HISTORY_QUOTA_PROBE_MS));
        if (started !== startedBefore) return false;
        if (isHistoryAccepted()) return navigate(...args);
      }
      throw error;
    }
  };
}
