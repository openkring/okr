import { ErrorHandler } from '@angular/core';

/**
 * Messages browsers emit when a lazily-imported ES module (an Angular lazy route
 * or `@defer` chunk) can't be fetched. After a deploy replaces the hashed chunk
 * files, a client still running the old build hits one of these:
 *   Firefox: "error loading dynamically imported module: https://…"
 *   Chrome/V8: "Failed to fetch dynamically imported module: https://…"
 *   Safari/WebKit: "Importing a module script failed."
 *
 * When the request for the missing chunk is caught by the SPA rewrite and served
 * `index.html` (200, `text/html`) instead of a 404, the module *loads* but fails
 * the MIME-type check — a different wording that must also be recognised (SCS-1A):
 *   Safari/WebKit: "'text/html' is not a valid JavaScript MIME type."
 *   Chrome/V8: 'Expected a JavaScript module script but the server responded with
 *              a MIME type of "text/html". …'
 *
 * Angular reports the same failure as NG0750 when the chunk belongs to a `@defer` block without an
 * `@error` block (SCS-RR, SCS-RQ). It swallows the browser's own rejection, so NG0750 is all there is.
 */
const STALE_CHUNK_RE =
  /\bNG0750\b|error loading dynamically imported module|Failed to fetch dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type|Expected a JavaScript module script/i;

/** sessionStorage key recording when we last auto-reloaded to recover a stale chunk. */
export const STALE_CHUNK_RELOAD_KEY = 'okr-stale-chunk-reload-at';

/** sessionStorage key recording when we last escalated a stale chunk to a full cache teardown. */
export const STALE_CHUNK_FORCE_KEY = 'okr-stale-chunk-force-at';

/** Never auto-reload twice within this window — guards against a reload loop. */
const RELOAD_MIN_INTERVAL_MS = 60 * 1000; // 1 minute

/** Escalate to a cache teardown at most once within this window. */
const FORCE_MIN_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

/** True when the error is a failed dynamic import of a (now-stale) lazy chunk. */
export function isStaleChunkError(error: unknown): boolean {
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : (error as { message?: string } | null | undefined)?.message ?? '';
  return STALE_CHUNK_RE.test(message);
}

/**
 * True while the document is being torn down (reload, navigation away, tab close).
 *
 * Safari aborts every in-flight request at that moment, a pending lazy-chunk import included,
 * which then rejects with "Importing a module script failed." — indistinguishable by message
 * from a stale chunk. It is not one: the chunk is fine, the page is leaving (KRING-H: the kring
 * web app's `/t/<tenantId>` link `location.replace`s to the tenant's own app ~1 s after boot).
 * Recovering from it would reload the page the user is leaving, fighting the navigation.
 *
 * Reset on `pageshow` so a bfcache restore does not silence a genuinely stale chunk later.
 * Same signal as `isPageUnloading` in `@okr/shared-i18n`, which this lib cannot import.
 */
let pageLeaving = false;

if (typeof window !== 'undefined') {
  const enter = () => (pageLeaving = true);
  window.addEventListener('pagehide', enter, { capture: true });
  window.addEventListener('beforeunload', enter, { capture: true });
  window.addEventListener('pageshow', () => (pageLeaving = false), { capture: true });
}

/** @see pageLeaving */
export function isPageLeaving(): boolean {
  return pageLeaving;
}

/** Set once we trigger a recovery reload — the page is on its way out. */
let recoveryInFlight = false;

/**
 * True once a recovery reload has been triggered on this page. Sentry's beforeSend
 * uses it to drop the error we are already recovering from, so a routine
 * stale-client-after-deploy never becomes an issue.
 */
export function isStaleChunkRecoveryInFlight(): boolean {
  return recoveryInFlight;
}

/**
 * Recover from a stale lazy-chunk failure by reloading once, which fetches the current
 * deployment instead of leaving the user on a broken page (SCS-19).
 *
 * A plain reload only helps a client that is stale by accident. When the chunk is STILL
 * missing right after that reload, the client is pinned to the old build by something a
 * reload cannot clear — in practice ngsw, which re-serves the very index.html/asset set
 * that lacks the chunk (SCS-1A: a client on a 6-week-old release kept failing the day
 * after a deploy). So the repeat failure escalates ONCE to `forceBootRecovery()`, which
 * unregisters the service worker and drops its caches before reloading. That is the same
 * teardown the boot-error screen offers the user by hand; here it runs unattended, because
 * a failed lazy route leaves no screen to press anything on.
 *
 * Returns true only when `error` was a stale-chunk failure AND a recovery (reload or
 * teardown) was triggered — i.e. the caller may drop the error. Returns false for
 * unrelated errors and for a failure that survived BOTH steps, so that genuinely broken
 * deploy stays reportable.
 *
 * VersionCheckService already reloads when the *service worker* declares its state
 * unrecoverable, but that path can't fire before the SW takes control
 * (registerWhenStable:30000) or when the SW is disabled.
 *
 * @param targetUrl  an in-app url the user was navigating to when the chunk failed: the
 *                   recovery loads it instead of reloading the page they are leaving, so a
 *                   tap on «Mein Kalender» ends on the calendar, not back on the dashboard.
 */
export function recoverFromStaleChunk(error: unknown, targetUrl?: string): boolean {
  if (!isStaleChunkError(error)) return false;
  if (typeof window === 'undefined') return false;
  // An import aborted by the page's own departure — nothing to recover, and a reload here would
  // cancel the navigation in progress. Report it as handled so the caller drops it.
  if (pageLeaving) return true;
  // Without a network the chunk is missing for that reason, not because it is stale. A reload cannot
  // fetch it, and the teardown would delete the very caches the app runs from offline.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const now = Date.now();
  try {
    // Every storage access sits inside the try: Chrome throws a SecurityError on the mere
    // property lookup when site data is blocked for the origin (see recoverFromBootFailure).
    if (typeof sessionStorage === 'undefined') return false;
    const lastReloadAt = Number(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY) ?? 0);
    if (now - lastReloadAt >= RELOAD_MIN_INTERVAL_MS) {
      sessionStorage.setItem(STALE_CHUNK_RELOAD_KEY, String(now));
    } else {
      // The reload already happened and the chunk is still gone — escalate, once.
      const lastForceAt = Number(sessionStorage.getItem(STALE_CHUNK_FORCE_KEY) ?? 0);
      if (now - lastForceAt < FORCE_MIN_INTERVAL_MS) return false;
      sessionStorage.setItem(STALE_CHUNK_FORCE_KEY, String(now));
      recoveryInFlight = true;
      void forceBootRecovery();
      return true;
    }
  } catch { return false; }
  recoveryInFlight = true;
  const target = sameOriginPath(targetUrl);
  if (target) window.location.assign(target);
  else window.location.reload();
  return true;
}

/**
 * `targetUrl` as an absolute same-origin url, or undefined. Menu urls come from Firestore, and the router accepts
 * anything as a path — `javascript:…` or `//other.host` must never reach `location.assign`.
 */
export function sameOriginPath(targetUrl: string | undefined): string | undefined {
  if (!targetUrl || !targetUrl.startsWith('/') || targetUrl.startsWith('//') || targetUrl.startsWith('/\\')) return undefined;
  try {
    const origin = window.location.origin;
    const parsed = new URL(targetUrl, origin);
    if (parsed.origin !== origin || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return undefined;
    // The absolute href, never pathname+search: URL normalises '/.//evil.example' to the path '//evil.example',
    // which location.assign would read as protocol-relative.
    return parsed.href;
  } catch { return undefined; }
}

/**
 * Recover from stale-chunk failures that never reach Angular's ErrorHandler.
 *
 * A rejected dynamic import often surfaces as an unhandled promise rejection instead
 * (SCS-1N: mechanism `auto.browser.global_handlers.onunhandledrejection`), so
 * ChunkLoadErrorHandler below never sees it and the user is left on a dead page.
 * Both paths share the same one-reload-per-minute guard.
 *
 * Call this BEFORE Sentry.init so this listener runs before Sentry's own
 * onunhandledrejection handler and the in-flight flag is set when beforeSend reads it.
 */
export function registerStaleChunkRecovery(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('unhandledrejection', (event) => {
    // preventDefault only silences the browser's own console report; Sentry's
    // listener still fires, which is why beforeSend checks the in-flight flag.
    if (recoverFromStaleChunk(event.reason)) event.preventDefault();
  });
}

/** Upper bound for the key list in a `describeNonError` message. */
const NON_ERROR_DETAIL_MAX = 300;

/**
 * True for the values Sentry's Angular ErrorHandler can report on its own: a string, an
 * `Error`, or an error-like object (string `name` + `message`, optional string `stack`).
 * Mirrors `isErrorOrErrorLikeObject` in `@sentry/angular`'s errorhandler.
 */
export function isReportableError(value: unknown): boolean {
  if (typeof value === 'string' || value instanceof Error) return true;
  if (value === null || typeof value !== 'object') return false;
  const c = value as { name?: unknown; message?: unknown; stack?: unknown };
  return typeof c.name === 'string' && typeof c.message === 'string'
    && (c.stack === undefined || typeof c.stack === 'string');
}

/**
 * One-line description of a thrown value that is not an Error — its type, constructor, Event
 * type and top-level key NAMES — so the report says WHAT was thrown.
 *
 * Never the values: the message is free text, which Sentry's key-based scrubbing does not
 * reach, and a thrown object can be a Firestore doc or an auth payload carrying personal data
 * or tokens. Primitives are reduced to their type for the same reason (a thrown string never
 * gets here — it is reportable as-is).
 */
export function describeNonError(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value !== 'object') return typeof value;
  const ctor = (value as object).constructor?.name || 'Object';
  // An Event (e.g. an <img>/<script> `error` event, or a rejected FileReader) has no own keys.
  const eventType = typeof Event !== 'undefined' && value instanceof Event ? ` type=${value.type}` : '';
  const keys = Object.keys(value).join(',').slice(0, NON_ERROR_DETAIL_MAX);
  return `${ctor}${eventType} keys=[${keys}]`;
}

/**
 * ErrorHandler that recovers from stale lazy-chunk failures by reloading once, and
 * delegates every other error to the wrapped handler (Sentry's).
 *
 * A thrown value that is neither a string nor an Error (`undefined`, a plain object, an
 * Event) is wrapped in an Error that describes it. Sentry would otherwise file it as a
 * stackless "Handled unknown error" with no trace of the value (SCS-EJ), and group every
 * such case into that one bucket.
 */
export class ChunkLoadErrorHandler implements ErrorHandler {
  constructor(private readonly delegate: ErrorHandler) {}

  handleError(error: unknown): void {
    if (recoverFromStaleChunk(error)) return;
    if (!isReportableError(error)) {
      this.delegate.handleError(new Error(`Non-Error thrown: ${describeNonError(error)}`, { cause: error }));
      return;
    }
    this.delegate.handleError(error);
  }
}

/** sessionStorage key recording when we last auto-reloaded to recover a failed app-shell boot. */
export const BOOT_FAILURE_RELOAD_KEY = 'okr-boot-failure-reload-at';

/**
 * Recover from an app shell that never rendered — the `@error` branch of the root `@defer`
 * in `okr-root` (SCS-7N).
 *
 * That branch is NOT reachable from `ChunkLoadErrorHandler` or `registerStaleChunkRecovery`:
 * Angular catches the deferred import's rejection internally, renders `@error`, and neither
 * rethrows into `ErrorHandler` nor leaves an unhandled rejection. So the user was left on a
 * dead-end page telling them to "try again" with nothing to press, and no Sentry event was
 * ever filed for the failure itself.
 *
 * Uses its own guard key rather than STALE_CHUNK_RELOAD_KEY so a boot failure still gets its
 * one automatic retry even when a stale-chunk reload already happened in this session.
 *
 * Returns true when the reload was triggered — false on the server, without sessionStorage,
 * or when the guard already fired (i.e. reloading did not help, so leave the retry to the user).
 */
export function recoverFromBootFailure(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    // The `typeof` guard must live INSIDE the try, and so must every access: Chrome throws a
    // SecurityError on the mere `sessionStorage` property lookup when site data is blocked for
    // the origin — which is exactly the environment that produces this failure mode (SCS-7N).
    // Degrade to "no automatic retry" rather than throwing out of the error screen itself.
    if (typeof sessionStorage === 'undefined') return false;
    const lastReloadAt = Number(sessionStorage.getItem(BOOT_FAILURE_RELOAD_KEY) ?? 0);
    if (Date.now() - lastReloadAt < RELOAD_MIN_INTERVAL_MS) return false;
    sessionStorage.setItem(BOOT_FAILURE_RELOAD_KEY, String(Date.now()));
  } catch { return false; }
  window.location.reload();
  return true;
}

/**
 * User-initiated retry from the boot-error screen: tear down the caching layers that can pin a
 * client to a broken build, then reload.
 *
 * Also the escalation step of `recoverFromStaleChunk` (SCS-1A), where a failed lazy route leaves
 * no screen to press anything on. That caller carries its own one-shot guard.
 *
 * Unlike `recoverFromBootFailure` this is NOT rate-limited — the user asked for it — and it goes
 * further than a plain reload because the failure survives one by definition (the automatic retry
 * already ran). Unregistering ngsw and dropping its caches is what the user would otherwise have
 * to do by hand in the browser settings. Every step is best-effort: in a storage-denied context
 * these APIs throw or are absent, and the reload must still happen.
 */
export async function forceBootRecovery(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(BOOT_FAILURE_RELOAD_KEY);
  } catch { /* storage denied — see recoverFromBootFailure */ }
  try {
    if ('serviceWorker' in navigator) {
      // Keep the FCM worker (scope /firebase-cloud-messaging-push-scope): unregistering it
      // revokes the push subscription, and the device gets no notification until the app
      // registers a new token. It caches nothing, so it cannot pin a broken build.
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs
        .filter(r => !r.scope.includes('/firebase-cloud-messaging-push-scope'))
        .map(r => r.unregister()));
    }
  } catch { /* denied or unsupported */ }
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
  } catch { /* denied or unsupported */ }
  window.location.reload();
}
