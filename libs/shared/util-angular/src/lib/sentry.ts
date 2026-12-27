import type { HttpInterceptorFn } from '@angular/common/http';
import { addBreadcrumb, captureMessage, flush, getClient, isEnabled, setTag, setUser } from '@sentry/angular';
import type { Breadcrumb, BrowserOptions, ErrorEvent, EventHint } from '@sentry/angular';
import { redactSensitive, stripPii, stripUrlQueriesInText, stripUrlQuery } from '@okr/shared-util-core';
import { catchError } from 'rxjs';
import { isPageLeaving, isStaleChunkError, isStaleChunkRecoveryInFlight } from './chunk-load-error-handler';
import { FIRESTORE_QUEUE_FAILURE_TAG, isFirestoreQueueRecoveryInFlight } from './firestore-queue-recovery';
import { getRecentFailedRequests, hasRecentFailedRequest } from './failed-request-recorder';
import { getDeviceSupportTags } from './device-support';

/** Sentry configuration as emitted into environment.ts by set-env.js. */
export interface SentryConfig {
  dsn: string;
  environment: 'development' | 'staging' | 'production';
  release: string;
  tracesSampleRate: number;
  enabled: boolean;
}

/**
 * A quick file-transfer personal link carries its bearer token in the path — the app page, short
 * `/t/<token>` or long `/public/file-transfer/<token>`, and the public API
 * `/public/api/v1/file-transfer/<token>[/file|/view]` (spec 1.115). `/t/` is matched only as a path's FIRST segment (after a
 * host, the string start, whitespace or a quote), so `/s/t/…` or `/assets/t/…` are left alone.
 */
const FILE_TRANSFER_TOKEN_RE = /(\/public\/(?:api\/v1\/)?file-transfer\/|(?:^|[\s"'(]|\/\/[^/\s"'<>?#]+)\/t\/)[^/?#\s"'<>)]+/g;

/**
 * The personal link of a journal guest, `/g/<journal>/<code>` (spec 1.243): the code is the guest's only credential. Like
 * `/t/` only as a path's first segment, but also after a `=` (an address in a query) and without its first slash after a
 * quote (the router's «Cannot match any routes. URL Segment: 'g/…'»). Journal and query stay.
 */
const GUEST_CODE_RE = /((?:(?:^|[\s"'(=]|\/\/[^/\s"'<>?#]+)\/|["'])g\/[^/?#\s"'<>)]+\/)[^/?#\s"'<>)]+/g;

/** Replaces the secret of a personal link (file transfer, journal guest) with `[token]` wherever it appears in a string. */
export function redactLinkTokens<T extends string | undefined>(text: T): T {
  return (typeof text === 'string' ? text.replace(FILE_TRANSFER_TOKEN_RE, '$1[token]').replace(GUEST_CODE_RE, '$1[token]') : text) as T;
}

/** How deep `redactDeep` follows: Sentry has cut an event's data to three levels before `beforeSend`. */
const REDACT_DEPTH = 6;

/** A copy of an event's free-form data with every string redacted. Only for data Sentry has normalised (no cycles). */
function redactDeep<T>(value: T, depth = REDACT_DEPTH): T {
  if (typeof value === 'string') return redactLinkTokens(value) as T;
  if (typeof value !== 'object' || value === null || depth === 0) return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth - 1)) as T;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, depth - 1)])) as T;
}

/** Sentry's transaction event type (not re-exported by @sentry/angular). */
type TransactionEvent = Parameters<NonNullable<BrowserOptions['beforeSendTransaction']>>[0];

/**
 * Scrubs a breadcrumb's message and the URL-bearing data fields (navigation from/to, fetch/xhr url, the texts of a
 * console call; objects in one are scrubbed in `beforeSend`, once Sentry has normalised them).
 * A fetch/xhr url also loses its query string and fragment: a request such as the geocoder's
 * `?address=<street, zip, city>` would otherwise carry a home address into Sentry (spec 1.162).
 */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  breadcrumb.message = redactLinkTokens(breadcrumb.message);
  const data = breadcrumb.data;
  if (data) {
    for (const key of ['url', 'from', 'to']) {
      if (typeof data[key] === 'string') data[key] = redactLinkTokens(data[key] as string);
    }
    if (Array.isArray(data['arguments'])) {
      data['arguments'] = data['arguments'].map((arg: unknown) => (typeof arg === 'string' ? redactLinkTokens(arg) : arg));
    }
    if ((breadcrumb.category === 'xhr' || breadcrumb.category === 'fetch') && typeof data['url'] === 'string') {
      data['url'] = stripUrlQuery(data['url'] as string);
    }
  }
  return breadcrumb;
}

/** Token scrub of the parts of an event that carry the page or request URL, the referrer and free-form data included. */
function scrubEventUrls(event: ErrorEvent | TransactionEvent): void {
  if (event.request?.url) event.request.url = redactLinkTokens(event.request.url);
  if (event.request?.headers) event.request.headers = redactDeep(event.request.headers);
  if (event.transaction) event.transaction = redactLinkTokens(event.transaction);
  if (event.message) event.message = redactLinkTokens(event.message);
  event.exception?.values?.forEach((v) => {
    v.value = redactLinkTokens(v.value);
    // a script inline in the page document has the page's address as its file
    v.stacktrace?.frames?.forEach((f) => {
      f.filename = redactLinkTokens(f.filename);
      f.abs_path = redactLinkTokens(f.abs_path);
    });
  });
  event.breadcrumbs?.forEach((b) => {
    scrubBreadcrumb(b);
    if (b.data) b.data = redactDeep(b.data);
  });
  if (event.extra) event.extra = redactDeep(event.extra);
  if (event.contexts) event.contexts = redactDeep(event.contexts);
}

/** Span/trace data keys that hold nothing but a URL's query string or fragment. */
const QUERY_DATA_KEYS = ['http.query', 'http.fragment', 'url.query', 'url.fragment'];
/** Span/trace data keys that hold a whole URL. */
const URL_DATA_KEYS = ['url', 'http.url', 'url.full'];

/**
 * Drops the query/fragment keys and strips query and fragment from every other string value — the
 * URL keys as a whole, any other value wherever it contains a URL (spec 1.162).
 */
function scrubSpanData(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  for (const key of QUERY_DATA_KEYS) delete data[key];
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== 'string') continue;
    const redacted = redactLinkTokens(value);
    data[key] = URL_DATA_KEYS.includes(key) ? stripUrlQuery(redacted) : stripUrlQueriesInText(redacted);
  }
}

/**
 * A span description without its URL query: an http span (`GET <url>`) is rebuilt as method + bare
 * URL, so nothing after the `?` survives whatever characters it holds; other spans get the text scrub.
 */
function scrubSpanDescription(op: string | undefined, description: string | undefined): string | undefined {
  const redacted = redactLinkTokens(description);
  if (typeof redacted !== 'string') return redacted;
  const space = redacted.indexOf(' ');
  if (op?.startsWith('http') && space > 0) {
    return `${redacted.slice(0, space)} ${stripUrlQuery(redacted.slice(space + 1))}`;
  }
  return stripUrlQueriesInText(redacted);
}

/**
 * Transactions (tracing) carry the page URL as name and the fetched URLs in their spans. Span URLs
 * also lose their query string and fragment (the geocoder's `?address=…`, spec 1.162).
 */
export function beforeSendTransaction(event: TransactionEvent): TransactionEvent {
  scrubEventUrls(event);
  scrubSpanData(event.contexts?.trace?.data as Record<string, unknown> | undefined);
  event.spans?.forEach((span) => {
    span.description = scrubSpanDescription(span.op, span.description);
    scrubSpanData(span.data as Record<string, unknown> | undefined);
  });
  return event;
}

/** Final scrubbing gate — runs on every event before it leaves the client. */
export function beforeSend(event: ErrorEvent, _hint: EventHint): ErrorEvent | null {
  // Backstop: never send development noise (enabled:false already prevents this in dev).
  if (event.environment === 'development') return null;

  // Backstop against stale prod config on a dev server (SCS-1N): a release build
  // regenerates environment.ts with enabled:true/environment:'production'; a localhost
  // tab bundled from that file then reports dev-serve noise (e.g. chunk-invalidation
  // errors after a rebuild) as production. The explicit-port check keeps Capacitor
  // native shells (capacitor://localhost, https://localhost — no port) reporting.
  const loc = globalThis.location;
  if (loc && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(loc.hostname) && loc.port !== '') return null;

  // A stale client after a deploy is expected, not a defect: registerStaleChunkRecovery
  // already triggered the reload that fixes it, so don't also file an issue (SCS-1N).
  // Only the *recovered* case is dropped — when the loop guard suppresses the reload
  // (a genuinely broken deploy) the flag stays false and the event goes through.
  if (isStaleChunkRecoveryInFlight()) return null;

  // A lazy-chunk import the browser aborted because the page is navigating away (KRING-H) —
  // the chunk exists, the user simply left. recoverFromStaleChunk already ignores it.
  if (isPageLeaving() && event.exception?.values?.some((v) => isStaleChunkError(v.value ?? ''))) return null;

  // A failed Firestore AsyncQueue throws its b815 assertion once per watch-stream message
  // until the tab is reloaded — dozens of identical events per incident (SCS-4P). The
  // failure is reported ONCE, explicitly and with the underlying fault attached, by
  // the recovery (firestore-queue-recovery.ts); drop the raw fault and the flood that follow it. When the loop guard
  // suppresses the reload (reloading did not help) the flag stays false and events go through.
  // The explicit report itself is tagged and must pass: the flag is already set when Sentry
  // runs beforeSend on it, so without the exemption the recovery silenced its own report.
  if (isFirestoreQueueRecoveryInFlight() && event.tags?.[FIRESTORE_QUEUE_FAILURE_TAG] !== 'true') return null;

  // Injected in-app-browser script, not our code (SCS-4A): the Google iOS app scans the
  // page with a recursive DOM walker (findTopmostVisibleElement → isOpaqueElement → isImage)
  // that blows the stack on a long CMS page. The frames carry OUR page URL because the
  // script is injected inline, so denyUrls can't catch it and the message
  // ("Maximum call stack size exceeded") is too generic for ignoreErrors — match the
  // function names instead. Nothing on our side is actionable.
  const injectedScanner = /^(findTopmostVisibleElement|isOpaqueElement|isImage)$/;
  const fromInjectedScanner = event.exception?.values?.some((v) =>
    v.stacktrace?.frames?.some((f) => injectedScanner.test(f.function ?? '')),
  );
  if (fromInjectedScanner) return null;

  // The same Google iOS app injects more inline script than the DOM walker above (SCS-JM:
  // "Error: Na" from a minified `zi`, thrown as the network dropped, frames at lines 202–521
  // of a 110-line index.html). Function names are minified and change per app version, so
  // match the shape instead: in the Google app, an event whose every frame sits in the page
  // document rather than a script file came from injected code. Ours always ships as .js chunks.
  if (isGoogleAppIos() && isFromInlinePageScriptOnly(event)) return null;

  // Edge on iOS injects its own scripts (translator, Copilot, read-aloud …) that reject with a
  // bare `{ status: 504, message: 'Gateway Timeout', details: {} }` when their Microsoft backend
  // times out (SCS-B2, and in hindsight SCS-A8: 15 of 15 events Edge iOS, no other browser).
  // No request of ours failed beforehand — the recorder would have listed it — so nothing is
  // actionable. A real app failure still reports: it leaves a trace in the recorder.
  if (isUnownedObjectRejection(event) && isEdgeIos() && !hasRecentFailedRequest(/./, EDGE_IOS_QUIET_MS)) return null;

  // An object rejection has no stacktrace and a title that names only its keys
  // ("…with keys: details, message, status"). Say what it actually was, and list the
  // requests that failed just before it — otherwise there is nothing to go on at all.
  describeObjectRejection(event);
  const failed = getRecentFailedRequests();
  if (failed.length > 0) {
    event.extra = { ...event.extra, recentFailedRequests: failed.map((r) => redactLinkTokens(`${r.status} ${r.url}`)) };
  }
  scrubEventUrls(event);

  // Whether the app was in the background: WebKit appears to cut IndexedDB off there (KRING-W).
  const pageVisibility = globalThis.document?.visibilityState;
  if (pageVisibility) event.tags = { ...event.tags, pageVisibility };

  if (event.message) event.message = redactSensitive(event.message);
  event.exception?.values?.forEach((v) => { v.value = redactSensitive(v.value); });
  event.breadcrumbs?.forEach((b) => { b.message = redactSensitive(b.message); });

  return event;
}

/** How far back a failed request of ours still makes an Edge-iOS object rejection plausibly ours. */
const EDGE_IOS_QUIET_MS = 60_000;

/** Microsoft Edge on iOS identifies itself with an `EdgiOS/<version>` user-agent token. */
function isEdgeIos(): boolean {
  return /\bEdgiOS\//.test(globalThis.navigator?.userAgent ?? '');
}

/** The Google iOS app (its in-app browser) identifies itself with a `GSA/<version>` user-agent token. */
function isGoogleAppIos(): boolean {
  return /\bGSA\//.test(globalThis.navigator?.userAgent ?? '');
}

/**
 * True when the event has frames and every one of them points at the page document itself
 * (`/private/…`, `https://host/…`) instead of a `.js`/`.mjs` script file — i.e. inline script.
 */
function isFromInlinePageScriptOnly(event: ErrorEvent): boolean {
  const frames = event.exception?.values?.flatMap((v) => v.stacktrace?.frames ?? []) ?? [];
  if (frames.length === 0) return false;
  return frames.every((f) => {
    const file = (f.abs_path ?? f.filename ?? '').split(/[?#]/)[0];
    if (!file || !/^(\/|https?:\/\/)/.test(file)) return false;
    return !/\.m?js$/i.test(file);
  });
}

/** The `{ status, message, details }`-style payload Sentry serialises for object rejections. */
type SerializedRejection = { status?: unknown; message?: unknown };

function serializedRejection(event: ErrorEvent): SerializedRejection | undefined {
  const serialized = (event.extra as { __serialized__?: unknown } | undefined)?.__serialized__;
  return typeof serialized === 'object' && serialized !== null ? (serialized as SerializedRejection) : undefined;
}

/**
 * True for an unhandled rejection of a plain object with no frames of ours — i.e. one no
 * first-party `catch` could have caught, because the promise was never handed to us.
 */
function isUnownedObjectRejection(event: ErrorEvent): boolean {
  const values = event.exception?.values;
  if (!values || values.length !== 1) return false;
  const value = values[0];
  if (value.mechanism?.type !== 'onunhandledrejection') return false;
  if ((value.stacktrace?.frames?.length ?? 0) > 0) return false;
  return serializedRejection(event) !== undefined;
}

/**
 * Retitle an object rejection from its key list to its content — "Object captured as
 * promise rejection with keys: details, message, status" becomes "… : 504 Gateway
 * Timeout". This also splits the group: two unrelated subsystems rejecting with the same
 * key names no longer land in one issue.
 */
function describeObjectRejection(event: ErrorEvent): void {
  const serialized = serializedRejection(event);
  const value = event.exception?.values?.[0];
  if (!serialized || !value?.value?.startsWith('Object captured as promise rejection')) return;

  const status = typeof serialized.status === 'number' || typeof serialized.status === 'string' ? String(serialized.status) : '';
  const message = typeof serialized.message === 'string' ? serialized.message : '';
  const description = [status, message].filter(Boolean).join(' ');
  if (description) value.value = `Object captured as promise rejection: ${description}`;
}

/** One options object shared by every app, guaranteeing identical behaviour. */
export function buildSentryOptions(
  cfg: SentryConfig,
  integrations: BrowserOptions['integrations'],
): BrowserOptions {
  return {
    dsn: cfg.dsn,
    environment: cfg.environment,
    enabled: cfg.enabled,
    release: cfg.release,

    integrations,

    // Which device this is, and whether the build was ever compiled for it. Set here rather
    // than via setTag() so the tags are on the FIRST event too — a device below the build floor
    // typically fails early, long before login calls setSentryUser (SCS-9V). Sentry's own
    // os.version / browser.version arrive empty on every iOS event in this project, so these
    // are the only versions you can aggregate or alert on. See device-support.ts.
    initialScope: { tags: { ...getDeviceSupportTags() } },

    // Benign noise we never want as issues. Backstop only — the source helpers
    // (the file-source picker camera) already swallow camera cancellations; this guards any
    // call site that bypasses them. The Capacitor cancel message is "User cancelled photos app".
    ignoreErrors: [
      /User cancelled photos app/i,
      // Transient transport artifact, not a content bug: when Safari aborts an in-flight
      // request (reload / navigate-away / bfcache eviction) the Firebase SDK JSON-parses the
      // empty/truncated body and throws an end-of-input error. Per-call-site try/catch guards
      // (e.g. the AOC-bexio stat loaders) can't cover every in-flight request, so suppress the
      // whole class centrally. These messages only mean "input ended early" (truncated/empty),
      // never malformed content — a real bad response yields "Unexpected token …", and a failed
      // Cloud Function rejects as a FirebaseError, so nothing actionable is hidden.
      // Safari: "JSON Parse error: Unexpected EOF" · V8: "Unexpected end of JSON input" · Firefox: "unexpected end of data".
      /Unexpected EOF|Unexpected end of JSON input|unexpected end of data/i,
      // WebKit-internal rejection, not our code: WKWebView-based in-app browsers (DuckDuckGo,
      // Facebook, etc. on iOS) inject their own message-handler bridges; when a native handler
      // doesn't reply in time the injected JS rejects with this. It surfaces as an
      // onunhandledrejection with no stacktrace and nothing actionable on our side.
      /WKWebView API client did not respond to this postMessage/i,
      // Transient connectivity, not a defect (ELAB-1): the Firebase Auth SDK refreshes the ID
      // token on its own timer, and on a flaky mobile connection that request hits the SDK's
      // internal NetworkTimeout, which rejects with auth/network-request-failed. The rejection
      // escapes the SDK's own token machinery as an onunhandledrejection with no first-party
      // frames — the observed event came from a Pixel 9 sitting on a list page, not from any
      // call of ours. Nothing on our side is actionable: the SDK retries on the next tick and
      // an offline device simply cannot reach identitytoolkit/securetoken.
      // Safe to suppress as a whole class: every first-party auth call (login, loginWithToken,
      // resetPassword, confirmPasswordReset, logout, getFirebaseUid in AuthService) already
      // wraps its await in try/catch and reports to the user via toast without rethrowing, so
      // a network failure the user actually waits on never reaches Sentry through this path.
      /auth\/network-request-failed/i,
      // Browser-extension bridge, not our code (SCS-2B): a content script injected into the
      // page calls chrome/browser.runtime.sendMessage() and the extension's background page
      // is gone (tab closed, extension reloaded). Arrives as an onunhandledrejection with no
      // stacktrace; nothing on our side is actionable.
      /Invalid call to runtime\.sendMessage\(\)/i,
      // Browser-extension bridge, not our code (P13-1): an injected content script (the
      // pattern is documented for Microsoft Office / Outlook and several form-filler
      // extensions) rejects with "Object Not Found Matching Id:<n>, MethodName:<m>,
      // ParamCount:<n>" when its native/host object is gone. Arrives as an
      // onunhandledrejection with no stacktrace and no first-party frames; the message
      // shape is unique to that bridge, so nothing of ours can be hidden by it.
      /Object Not Found Matching Id:\d+, MethodName:/i,
      // Page teardown, not a defect (SCS-AN): the Firebase Auth SDK polls IndexedDB on its own
      // timer to keep the persisted auth state in sync across tabs. When the browser closes the
      // page (navigate away, iOS tab backgrounding, bfcache eviction) it closes the IDB
      // connection, and the already-scheduled poll then calls .transaction() on it. Arrives as
      // an onunhandledrejection whose every frame is inside @firebase/auth's indexed_db.ts —
      // we never call this API, so there is no promise of ours to catch, and the SDK re-reads
      // the state on the next tick or on the next page load. Scoped to "connection is closing";
      // a genuine IndexedDB failure (quota, blocked upgrade, corrupt store) carries a different
      // message and still reports.
      /The database connection is closing/i,
      // Storage purge, not a defect (SCS-AV): WebKit rejects every pending request on an
      // IndexedDB that is deleted underneath an open connection with exactly this message —
      // the user cleared the site's data, or iOS evicted it under storage pressure / ITP. On
      // iOS Firestore runs memory-only, so the only holders are the Firebase Auth persistence
      // poll and the Matrix store, and both self-heal: Auth re-reads on the next tick or next
      // load, matrix-js-sdk degrades the store to memory and pays one full sync. Arrives as an
      // onunhandledrejection carrying a bare DOMException (no stack). The message is
      // WebKit-internal and unique to the purge path, so no first-party failure can hide in it.
      /Database deleted by request of the user/i,
      // Same IndexedDB teardown, one step later (BKG-2): the Firebase heartbeat writer
      // (@firebase/app writeHeartbeatsToIndexedDB) hits the closing connection, catches that
      // and logs a warning — but the transaction then aborts, and idb's `tx.done` promise,
      // which the SDK no longer awaits, rejects with idb's synthetic
      // `new DOMException('AbortError', 'AbortError')`. Arrives as an onunhandledrejection with
      // no stack, milliseconds after the "Error thrown when writing to IndexedDB" warning. The
      // heartbeat is non-essential and rewritten on the next call. Anchored to the literal
      // message-equals-name shape, which only that fallback produces: a real abort (fetch,
      // our resumable upload) carries a descriptive message and still reports.
      /^(Error: )?AbortError: AbortError$/,
      // Firebase-internal floating promise, not our code (SCS-M0): getMessaging() re-runs its
      // own isSupported() check without awaiting it and throws from the detached .then() when
      // that second run returns false. FcmService already awaits isSupported() before calling
      // getMessaging(), so this only fires when the check flips between the two runs — its
      // IndexedDB probe (open + delete a throwaway DB) fails transiently, e.g. Safari on resume
      // from sleep with a dead Firestore channel. Push then simply stays off on that page load;
      // the next load re-checks. Every first-party messaging call (getToken in FcmService) is
      // awaited inside try/catch, so no failure the user waits on is hidden by this entry.
      /messaging\/(unsupported-browser|indexed-db-unsupported)/i,
    ],

    // Crashes inside third-party scripts we load but don't own. reCAPTCHA (pulled in by
    // Firebase AppCheck) throws inside its own obfuscated bundle on some clients (SCS-1Q:
    // "Cannot read properties of undefined (reading 'oT')" — every frame in
    // recaptcha__<lang>.js, typically a bot-like UA); nothing on our side is actionable.
    denyUrls: [/\/recaptcha\/releases\//],

    tracesSampleRate: cfg.tracesSampleRate,
    tracePropagationTargets: [
      /^https:\/\/[^/]*\.cloudfunctions\.net/,
      /^https:\/\/firestore\.googleapis\.com/,
    ],

    // DSG: do NOT auto-attach IP / headers / cookies.
    sendDefaultPii: false,

    beforeSend,
    beforeSendTransaction,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}

/**
 * Attaches failed HTTP calls as breadcrumbs (not separate issues, which would flood the
 * dashboard). The URL query string is stripped so identifiers never enter a breadcrumb.
 */
export const httpBreadcrumbInterceptor: HttpInterceptorFn = (req, next) =>
  next(req).pipe(
    catchError((err) => {
      addBreadcrumb({
        category: 'http',
        level: 'error',
        message: `${req.method} ${stripPii(req.urlWithParams)} → ${err?.status ?? '?'}`,
      });
      throw err;
    }),
  );

/** Set pseudonymous user/tenant/role context. id MUST be a Firebase UID, never an email. */
export function setSentryUser(id: string, tenant: string, roles: readonly string[]): void {
  setUser({ id });
  setTag('mandant', tenant);
  setTag('role', roles.join(','));
}

/** Clear all user context (call on logout). */
export function clearSentryUser(): void {
  setUser(null);
}

/**
 * Report that the app shell never rendered — the `@error` branch of the root `@defer` in
 * `okr-root` (SCS-7N).
 *
 * Angular swallows the deferred import's rejection to render `@error`, so neither
 * `ChunkLoadErrorHandler` nor the `unhandledrejection` listener ever sees it and the failure
 * produced no telemetry at all: the user reported a blank "Applikation konnte nicht geladen
 * werden" screen that had no matching Sentry issue. Report it explicitly instead.
 *
 * Lives here rather than in chunk-load-error-handler.ts because that module must not import
 * this one — `beforeSend` already depends on it.
 *
 * Returns a promise that settles once the event has been flushed (or the timeout elapsed), so a
 * caller that is about to reload the page can await it and not lose the report.
 */
export function reportBootFailure(context: Record<string, unknown> = {}): Promise<boolean> {
  captureMessage('App shell failed to load (root @defer @error)', {
    level: 'error',
    tags: { bootFailure: 'true' },
    extra: context,
  });
  // The recovery reload tears the page down; without a flush the event never leaves the client.
  return flush(2000).catch(() => false);
}

/**
 * A Sentry Crons monitor. Sent along with a check-in it creates the monitor on first use and
 * keeps it in sync afterwards (upsert) — no hand-made monitor in the Sentry UI to drift from code.
 * Field names are Sentry's wire format.
 */
export interface SentryMonitorConfig {
  schedule: { type: 'crontab'; value: string } | { type: 'interval'; value: number; unit: 'minute' | 'hour' | 'day' };
  /** Minutes after the expected time before a check-in counts as missed. */
  checkin_margin?: number;
  /** tz database name the crontab is read in, e.g. 'Europe/Zurich'. */
  timezone?: string;
  /** Consecutive missed/failed check-ins before Sentry opens an issue. */
  failure_issue_threshold?: number;
  /** Consecutive ok check-ins before Sentry resolves that issue again. */
  recovery_threshold?: number;
}

type SentryEnvelope = Parameters<NonNullable<ReturnType<typeof getClient>>['sendEnvelope']>[0];

/**
 * Send one `ok` check-in to a Sentry Crons monitor — a heartbeat whose ABSENCE Sentry alerts on.
 * That is the point: a client that is dead or offline can report nothing itself, so only a missing
 * heartbeat can reveal it.
 *
 * The browser SDK has no captureCheckIn (it ships only in the server SDKs), so the `check_in`
 * envelope item is built by hand and handed to the SDK's own transport: same DSN, CSP, rate
 * limits. Check-ins bypass beforeSend, hence the explicit development guard.
 *
 * Resolves true only when Sentry accepted it — false while offline, rate-limited or disabled.
 */
export async function sendSentryCheckIn(monitorSlug: string, monitorConfig: SentryMonitorConfig): Promise<boolean> {
  const client = getClient();
  if (!client || !isEnabled()) return false;
  const { release, environment } = client.getOptions();
  if (environment === 'development') return false;

  const checkIn = {
    check_in_id: globalThis.crypto?.randomUUID?.().replace(/-/g, '') ?? '0'.repeat(32),
    monitor_slug: monitorSlug,
    status: 'ok',
    release,
    environment,
    monitor_config: monitorConfig,
  };
  const envelope = [{ sent_at: new Date().toISOString() }, [[{ type: 'check_in' }, checkIn]]] as unknown as SentryEnvelope;
  try {
    // a failed fetch resolves with the error (the client swallows it), a success with a statusCode
    const response = (await client.sendEnvelope(envelope)) as { statusCode?: number } | undefined;
    return typeof response?.statusCode === 'number' && response.statusCode < 300;
  } catch {
    return false;
  }
}
