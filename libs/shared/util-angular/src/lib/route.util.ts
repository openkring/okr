import { Params, Router } from '@angular/router';
import { die, safeRootUrl } from '@okr/shared-util-core';
import { Subscription } from 'rxjs';
import { recoverFromStaleChunk } from './chunk-load-error-handler';

/************************************** routing helpers ********************************** */
/**
 * Convenience function to navigate to a url.
 * if queryParams is null, the url is called with navigateByUrl
 * if queryParams is a string, it is taken as backUrl.
 * else queryParams is used as a queryParams object
 * @param url the url to navigate to
 * @param queryParams the query parameters to pass
 */
export async function navigateByUrl(router: Router, url: string | undefined, queryParams?: Params): Promise<void> {
    if (!url || url.length === 0) die('route.util.navigateByUrl() -> ERROR: url is mandatory');
    if (!router) die('route.util.navigateByUrl() -> ERROR: router is mandatory');
    // Angular's Router only understands in-app (relative) URLs. An absolute URL — e.g. a Firebase
    // continueUrl like https://seeclub.org/auth/login — would be mis-parsed into a bogus route such
    // as /https:. Normalize it: keep same-origin links inside the SPA, hand genuine externals to the browser.
    if (/^https?:\/\//i.test(url)) {
      const parsed = new URL(url);
      const origin = globalThis.location?.origin;
      if (!origin || parsed.origin === origin) {
        url = parsed.pathname + parsed.search + parsed.hash;
      } else {
        globalThis.location.assign(url);
        return;
      }
    }
    // Skip navigation if already on the same URL (Ionic outlets throw on re-activation)
    const currentUrl = router.url.split('?')[0];
    if (currentUrl === url) return;
    const hasParams = queryParams != null && !Array.isArray(queryParams) && Object.keys(queryParams).length > 0;
    try {
      if (!hasParams) {
        await router.navigateByUrl(url);
      } else {
        await router.navigate([url], { queryParams });
      }
    }
    catch (ex: unknown) {
        // A lazy route whose chunk is gone (a client still on an older build after a deploy) rejects HERE. Swallowing it
        // left the user where they were with no reload and no Sentry event — the dashboard's «Zu Mein Kalender» did
        // nothing and the menu row fell back to the dashboard for a member on 7.66.0 after 7.66.3 shipped. Hand it to
        // the stale-chunk recovery, which loads the target on the current build (or tears down a pinned service worker).
        if (recoverFromStaleChunk(ex, hasParams ? undefined : url)) return;
        // Pass url/queryParams as arguments, not interpolated into the format string (CodeQL js/tainted-format-string).
        console.error('route.util.navigateByUrl() -> FAILED', url, queryParams, ex);
    }
}

/**
 * The tenant's `rootUrl` as the router reads it, for a guard to check and redirect to. `parseUrl` never throws: a url it
 * cannot parse ('/a/(b') becomes '/', which would ask for the root url again, and a part it skips ('/a//b' is '/a') would
 * hide that the url is the current one. Pass the result to `safeRootUrl` or `featureOffUrl` with the current url.
 */
export function normalizedRootUrl(router: Pick<Router, 'parseUrl'>, rootUrl: string | undefined | null): string {
  return router.parseUrl(safeRootUrl(rootUrl)).toString();
}

/**
 * Input transform that preserves a `true` default under `withComponentInputBinding()`.
 *
 * The router's component input binding sets EVERY declared input of a route-loaded component,
 * writing `undefined` for inputs the route does not provide — which silently overrides an
 * `input(true)` default (a toolbar/button then disappears on standalone routes). Applied as
 * `input(true, { transform: keepDefaultTrue })`, this restores the intended default while an
 * explicit binding such as `[showMenuButton]="false"` still wins.
 */
export function keepDefaultTrue(value: boolean | undefined | null): boolean {
    return value ?? true;
}

export function getSafeString(value: string | null | undefined, defaultValue: string): string {
    return value ?? defaultValue;
}

export function getSafeNumber(value: number | string | null, defaultValue: number): number {
    value ??= defaultValue;
    return (typeof value === 'string') ? Number(value) : value; 
}

export function getDefaultValue(parameterName: string, defaultValue?: string, isOptional = false): string {
    if (defaultValue) return defaultValue;
    if (isOptional) return '';
    die(`route.util.getDefaultValue() -> ERROR: parameter ${parameterName} is mandatory`);
}

/**
 * Unsubcribes safely from a Subscription. This is often used when parsing parameters from the route. That's why it is here.
 * @param subscription 
 */
export function closeSubscription(subscription: Subscription | undefined | null): void {
    if (subscription) {
      subscription.unsubscribe();
    }
}