import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorEvent } from '@sentry/angular';
import { beforeSend, beforeSendTransaction, buildSentryOptions, redactLinkTokens, scrubBreadcrumb, SentryConfig } from './sentry';
import { clearRecentFailedRequests, installFailedRequestRecorder } from './failed-request-recorder';

const cfg: SentryConfig = {
  dsn: 'https://abc@o1.ingest.de.sentry.io/2',
  environment: 'production',
  release: 'scs@1.2.3',
  tracesSampleRate: 0.1,
  enabled: true,
};

describe('buildSentryOptions', () => {
  it('passes through dsn, environment, release and enabled', () => {
    const o = buildSentryOptions(cfg, []);
    expect(o.dsn).toBe(cfg.dsn);
    expect(o.environment).toBe('production');
    expect(o.release).toBe('scs@1.2.3');
    expect(o.enabled).toBe(true);
  });

  it('never auto-attaches PII and always installs beforeSend', () => {
    const o = buildSentryOptions(cfg, []);
    expect(o.sendDefaultPii).toBe(false);
    expect(o.beforeSend).toBe(beforeSend);
  });

  it('suppresses transient aborted-request JSON-EOF noise across browsers', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    // Safari, V8/Chrome and Firefox variants of an empty/truncated JSON body.
    expect(matches('JSON Parse error: Unexpected EOF')).toBe(true);
    expect(matches('Unexpected end of JSON input')).toBe(true);
    expect(matches('JSON.parse: unexpected end of data')).toBe(true);
    // Must NOT swallow a genuinely malformed-content parse error.
    expect(matches('JSON Parse error: Unexpected token "<"')).toBe(false);
  });

  it('suppresses transient Firebase Auth token-refresh network timeouts (ELAB-1)', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    expect(matches('FirebaseError: Firebase: Error (auth/network-request-failed).')).toBe(true);
    // Must NOT swallow actionable auth failures that point at config or credentials.
    expect(matches('FirebaseError: Firebase: Error (auth/invalid-api-key).')).toBe(false);
    expect(matches('FirebaseError: Firebase: Error (auth/wrong-password).')).toBe(false);
    expect(matches('FirebaseError: Firebase: Error (auth/unauthorized-domain).')).toBe(false);
  });

  it('suppresses browser-extension runtime.sendMessage noise (SCS-2B)', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    expect(matches('Error: Invalid call to runtime.sendMessage(). Tab not found.')).toBe(true);
    expect(matches('Failed to send message to the server')).toBe(false);
  });

  it('suppresses browser-extension host-bridge noise (P13-1)', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    expect(matches('Non-Error promise rejection captured with value: Object Not Found Matching Id:1, MethodName:update, ParamCount:4')).toBe(true);
    expect(matches('Object Not Found Matching Id:7, MethodName:simulateEvent, ParamCount:4')).toBe(true);
    // Must NOT swallow our own not-found errors.
    expect(matches('Object not found')).toBe(false);
    expect(matches('FirebaseError: No document to update')).toBe(false);
  });

  it('suppresses the floating Firebase Messaging support-check rejection (SCS-M0)', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    expect(matches("FirebaseError: Messaging: This browser doesn't support the API's required to use the Firebase SDK. (messaging/unsupported-browser).")).toBe(true);
    expect(matches('FirebaseError: Messaging: (messaging/indexed-db-unsupported).')).toBe(true);
    // Must NOT swallow actionable messaging failures (bad VAPID key, SW registration).
    expect(matches('FirebaseError: Messaging: (messaging/token-subscribe-failed).')).toBe(false);
    expect(matches('FirebaseError: Messaging: (messaging/failed-service-worker-registration).')).toBe(false);
  });

  it('suppresses Firebase Auth IndexedDB polls that lose the connection on page teardown (SCS-AN)', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    expect(matches("InvalidStateError: Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.")).toBe(true);
    // Must NOT swallow actionable IndexedDB failures (quota, blocked upgrade, corrupt store).
    expect(matches('QuotaExceededError: The quota has been exceeded.')).toBe(false);
    expect(matches("InvalidStateError: Failed to execute 'transaction' on 'IDBDatabase': One of the specified object stores was not found.")).toBe(false);
  });

  it('suppresses WebKit IndexedDB purge rejections while a connection is open (SCS-AV)', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    expect(matches('UnknownError: Database deleted by request of the user')).toBe(true);
    expect(matches('Error: UnknownError: Database deleted by request of the user')).toBe(true);
    // Must NOT swallow other UnknownError / delete failures.
    expect(matches('UnknownError: Internal error opening backing store for indexedDB.open.')).toBe(false);
    expect(matches('FirebaseError: Missing or insufficient permissions.')).toBe(false);
  });

  it('suppresses the idb transaction-abort rejection the Firebase heartbeat leaves unawaited (BKG-2)', () => {
    const patterns = (buildSentryOptions(cfg, []).ignoreErrors ?? []) as RegExp[];
    const matches = (msg: string) => patterns.some((p) => p instanceof RegExp && p.test(msg));
    expect(matches('AbortError: AbortError')).toBe(true);
    expect(matches('Error: AbortError: AbortError')).toBe(true);
    // Must NOT swallow aborts that carry a real message — ours (resumable upload) or a fetch.
    expect(matches('AbortError: Upload aborted')).toBe(false);
    expect(matches('AbortError: The operation was aborted.')).toBe(false);
    expect(matches('Error: AbortError: AbortError in my handler')).toBe(false);
  });

  it('drops events originating inside the Google reCAPTCHA script (SCS-1Q)', () => {
    const patterns = (buildSentryOptions(cfg, []).denyUrls ?? []) as RegExp[];
    const matches = (url: string) => patterns.some((p) => p instanceof RegExp && p.test(url));
    // Frame filenames as they appear in real events: relative (first-party-looking) and absolute.
    expect(matches('/recaptcha/releases/A7KpaEASfhDcK0nXxgQEyyYv/recaptcha__en.js')).toBe(true);
    expect(matches('https://www.google.com/recaptcha/releases/abc/recaptcha__en.js')).toBe(true);
    expect(matches('https://www.gstatic.com/recaptcha/releases/abc/recaptcha__de.js')).toBe(true);
    // Must NOT swallow our own bundles.
    expect(matches('https://seeclub.org/main-ABC123.js')).toBe(false);
  });
});

describe('beforeSend', () => {
  // The suite's jsdom origin is a localhost dev-server URL; simulate a deployed
  // origin so the dev-server guard doesn't swallow the events under test.
  beforeEach(() => vi.stubGlobal('location', new URL('https://seeclub.org/')));
  afterEach(() => vi.unstubAllGlobals());

  it('drops development events entirely', () => {
    const event = { environment: 'development', message: 'boom' } as ErrorEvent;
    expect(beforeSend(event, {})).toBeNull();
  });

  it('drops events served from a localhost dev server even when the baked-in config claims production', () => {
    // A stale tab can run a bundle whose environment.ts was generated by a release
    // build (SCS-1N): environment says 'production' but the page is localhost:4201.
    vi.stubGlobal('location', new URL('http://localhost:4201/public/news'));
    const event = { environment: 'production', message: 'Failed to fetch dynamically imported module' } as ErrorEvent;
    expect(beforeSend(event, {})).toBeNull();
  });

  it('drops the stale-chunk error it is already recovering from (SCS-1N)', async () => {
    // Fresh module registry so the recovery flag starts unset and both modules share it.
    vi.resetModules();
    const { recoverFromStaleChunk } = await import('./chunk-load-error-handler');
    const { beforeSend: freshBeforeSend } = await import('./sentry');
    const event = () => ({ environment: 'production', message: 'boom' }) as ErrorEvent;

    expect(freshBeforeSend(event(), {})).not.toBeNull();

    sessionStorage.clear();
    vi.stubGlobal('location', Object.assign(new URL('https://seeclub.org/'), { reload: vi.fn() }));
    expect(recoverFromStaleChunk(new Error('Failed to fetch dynamically imported module: https://x/src-AB12.js'))).toBe(true);

    // The reload is under way — every event from this dying page is now noise.
    expect(freshBeforeSend(event(), {})).toBeNull();
  });

  it('drops the b815 flood but keeps the Firestore recovery\'s own report (SCS-4P, SCS-C3)', async () => {
    vi.resetModules();
    const { recoverFromFirestoreQueueFailure, FIRESTORE_QUEUE_FAILURE_TAG } = await import('./firestore-queue-recovery');
    const { beforeSend: freshBeforeSend } = await import('./sentry');

    sessionStorage.clear();
    vi.stubGlobal('location', Object.assign(new URL('https://seeclub.org/'), { reload: vi.fn() }));
    expect(recoverFromFirestoreQueueFailure(new Error('FIRESTORE (12.16.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815)'))).toBe(true);

    const flood = { environment: 'production', message: 'FIRESTORE (12.16.0) INTERNAL ASSERTION FAILED' } as ErrorEvent;
    expect(freshBeforeSend(flood, {})).toBeNull();

    // The one report that says the queue died and why. The flag is set before captureMessage
    // runs, and Sentry calls beforeSend asynchronously anyway, so the flag alone dropped it —
    // in two incidents not a single "auto-reloading" event ever reached Sentry.
    const report = {
      type: undefined,
      environment: 'production',
      message: 'Firestore AsyncQueue failed — auto-reloading',
      tags: { [FIRESTORE_QUEUE_FAILURE_TAG]: 'true' },
    } as ErrorEvent;
    expect(freshBeforeSend(report, {})).not.toBeNull();
  });

  it('tags whether the app was in the background (KRING-W)', () => {
    vi.stubGlobal('location', new URL('capacitor://localhost/tracker'));
    const event = { environment: 'production', message: 'boom', tags: { role: 'admin' } } as unknown as ErrorEvent;
    expect(beforeSend(event, {})?.tags).toEqual({ role: 'admin', pageVisibility: document.visibilityState });
  });

  it('keeps events from Capacitor native shells (localhost without an explicit port)', () => {
    vi.stubGlobal('location', new URL('https://localhost/home'));
    const event = { environment: 'production', message: 'boom' } as ErrorEvent;
    expect(beforeSend(event, {})).not.toBeNull();
  });

  it('drops the Google in-app browser DOM-scanner stack overflow (SCS-4A)', () => {
    const event = {
      environment: 'production',
      exception: {
        values: [{
          value: 'Maximum call stack size exceeded.',
          stacktrace: { frames: [{ function: 'isImage' }, { function: 'findTopmostVisibleElement' }] },
        }],
      },
    } as unknown as ErrorEvent;
    expect(beforeSend(event, {})).toBeNull();
  });

  it('redacts the message of a production event', () => {
    const event = { environment: 'production', message: 'fail for a@b.ch' } as ErrorEvent;
    const out = beforeSend(event, {});
    expect(out?.message).toBe('fail for [EMAIL]');
  });

  it('redacts exception values and breadcrumb messages', () => {
    const event = {
      environment: 'production',
      exception: { values: [{ value: 'AHV 756.1234.5678.90' }] },
      breadcrumbs: [{ message: 'iban CH93 0076 2011 6238 5295 7' }],
    } as unknown as ErrorEvent;
    const out = beforeSend(event, {});
    expect(out?.exception?.values?.[0].value).toContain('[AHV]');
    expect(out?.breadcrumbs?.[0].message).toContain('[IBAN]');
  });
});

describe('beforeSend and imports aborted by navigation (KRING-H)', () => {
  beforeEach(() => vi.stubGlobal('location', new URL('https://app.kring.ch/t/scs')));
  afterEach(() => {
    window.dispatchEvent(new Event('pageshow'));
    vi.unstubAllGlobals();
  });

  const chunkEvent = () =>
    ({ environment: 'production', exception: { values: [{ type: 'TypeError', value: 'Importing a module script failed.' }] } }) as ErrorEvent;

  it('drops a chunk-import failure while the page is leaving', () => {
    window.dispatchEvent(new Event('beforeunload'));
    expect(beforeSend(chunkEvent(), {})).toBeNull();
  });

  it('keeps unrelated errors while the page is leaving', () => {
    window.dispatchEvent(new Event('pagehide'));
    const event = { environment: 'production', exception: { values: [{ type: 'Error', value: 'boom' }] } } as ErrorEvent;
    expect(beforeSend(event, {})).not.toBeNull();
  });

  it('keeps a chunk-import failure on a page that is not leaving', () => {
    expect(beforeSend(chunkEvent(), {})).not.toBeNull();
  });
});

describe('beforeSend and unowned object rejections (SCS-A8)', () => {
  /** The event shape Sentry builds for `Promise.reject({ status, message, details })`. */
  const objectRejection = (serialized: Record<string, unknown>): ErrorEvent =>
    ({
      environment: 'production',
      extra: { __serialized__: serialized },
      exception: {
        values: [
          {
            type: 'UnhandledRejection',
            value: 'Object captured as promise rejection with keys: details, message, status',
            mechanism: { type: 'onunhandledrejection', handled: false },
          },
        ],
      },
    }) as unknown as ErrorEvent;

  beforeEach(() => vi.stubGlobal('location', new URL('https://seeclub.org/')));

  afterEach(() => {
    vi.unstubAllGlobals();
    clearRecentFailedRequests();
  });

  it('keeps an anonymous rejection outside Edge on iOS', () => {
    const sent = beforeSend(objectRejection({ status: 504, message: 'Gateway Timeout' }), {} as never);
    expect(sent).not.toBeNull();
  });

  it('retitles the rejection with its status and message instead of its key names', () => {
    const sent = beforeSend(objectRejection({ status: 504, message: 'Gateway Timeout' }), {} as never);
    expect(sent?.exception?.values?.[0].value).toBe('Object captured as promise rejection: 504 Gateway Timeout');
  });

  it('leaves the title alone when the payload says nothing useful', () => {
    const sent = beforeSend(objectRejection({ details: {} }), {} as never);
    expect(sent?.exception?.values?.[0].value).toBe('Object captured as promise rejection with keys: details, message, status');
  });

  it('never drops an error that carries a stacktrace', () => {
    const event = objectRejection({ status: 504 });
    event.exception!.values![0].stacktrace = { frames: [{ function: 'confirm' }] };
    expect(beforeSend(event, {} as never)).not.toBeNull();
  });
});

describe('beforeSend and Edge-iOS injected rejections (SCS-B2)', () => {
  const EDGE_IOS_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/153.0.4234.0 Mobile/15E148 Safari/605.1.15';
  const SAFARI_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';

  const objectRejection = (): ErrorEvent =>
    ({
      environment: 'production',
      extra: { __serialized__: { status: 504, message: 'Gateway Timeout', details: {} } },
      exception: {
        values: [
          {
            type: 'UnhandledRejection',
            value: 'Object captured as promise rejection with keys: details, message, status',
            mechanism: { type: 'onunhandledrejection', handled: false },
          },
        ],
      },
    }) as unknown as ErrorEvent;

  /** The recorder wraps fetch once; tests swap the response behind a stable stub. */
  let fetchImpl: () => Promise<Response> = () => Promise.resolve(new Response(''));
  globalThis.fetch = (() => fetchImpl()) as typeof fetch;
  installFailedRequestRecorder();

  const withUserAgent = (ua: string): void => { vi.stubGlobal('navigator', { userAgent: ua }); };

  beforeEach(() => vi.stubGlobal('location', new URL('https://app.seeclub.org/auth/confirm')));

  afterEach(() => {
    vi.unstubAllGlobals();
    clearRecentFailedRequests();
  });

  it('drops an unowned object rejection on Edge iOS when none of our requests failed', () => {
    withUserAgent(EDGE_IOS_UA);
    expect(beforeSend(objectRejection(), {} as never)).toBeNull();
  });

  it('keeps it on Edge iOS when a request of ours failed just before', async () => {
    withUserAgent(EDGE_IOS_UA);
    fetchImpl = () => Promise.resolve(new Response('', { status: 504 }));
    await fetch('https://app.seeclub.org/api/x');
    const sent = beforeSend(objectRejection(), {} as never);
    expect(sent?.extra?.['recentFailedRequests']).toEqual(['504 https://app.seeclub.org/api/x']);
  });

  it('keeps the same rejection on any other browser', () => {
    withUserAgent(SAFARI_UA);
    expect(beforeSend(objectRejection(), {} as never)).not.toBeNull();
  });

  it('keeps a rejection with a stacktrace on Edge iOS', () => {
    withUserAgent(EDGE_IOS_UA);
    const event = objectRejection();
    event.exception!.values![0].stacktrace = { frames: [{ function: 'confirm' }] };
    expect(beforeSend(event, {} as never)).not.toBeNull();
  });
});

describe('beforeSend and Google-app injected inline script (SCS-JM)', () => {
  const GSA_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/447.9.1016606130 Mobile/15E148 Safari/604.1';
  const SAFARI_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1';
  const PAGE = 'https://app.seeclub.org/private/dashboard/c-contentpage';

  const rejection = (absPaths: string[]): ErrorEvent =>
    ({
      environment: 'production',
      exception: {
        values: [{
          type: 'Error',
          value: 'Na',
          mechanism: { type: 'auto.browser.global_handlers.onunhandledrejection', handled: false },
          stacktrace: { frames: absPaths.map((abs_path, i) => ({ abs_path, filename: new URL(abs_path).pathname, function: i === 1 ? 'zi' : undefined, lineno: 202 + i })) },
        }],
      },
    }) as unknown as ErrorEvent;

  const withUserAgent = (ua: string): void => { vi.stubGlobal('navigator', { userAgent: ua }); };

  beforeEach(() => vi.stubGlobal('location', new URL(PAGE)));
  afterEach(() => vi.unstubAllGlobals());

  it('drops an error whose every frame is in the page document in the Google app', () => {
    withUserAgent(GSA_UA);
    expect(beforeSend(rejection([PAGE, PAGE, PAGE]), {})).toBeNull();
  });

  it('keeps it when one frame is in one of our script chunks', () => {
    withUserAgent(GSA_UA);
    expect(beforeSend(rejection([PAGE, 'https://app.seeclub.org/chunk-CdBxgH90.js']), {})).not.toBeNull();
  });

  it('keeps the same inline-only error in any other browser', () => {
    withUserAgent(SAFARI_UA);
    expect(beforeSend(rejection([PAGE, PAGE]), {})).not.toBeNull();
  });

  it('keeps an error without frames in the Google app', () => {
    withUserAgent(GSA_UA);
    const event = { environment: 'production', exception: { values: [{ type: 'Error', value: 'Na' }] } } as unknown as ErrorEvent;
    expect(beforeSend(event, {})).not.toBeNull();
  });
});

describe('file-transfer token scrubbing (spec 1.115)', () => {
  const TOKEN = 'AbC-123_xyzAbC-123_xyzAbC-123_xyzAbC-123_x';

  it('replaces the token in app page and public API paths', () => {
    expect(redactLinkTokens(`https://app.seeclub.org/public/file-transfer/${TOKEN}`))
      .toBe('https://app.seeclub.org/public/file-transfer/[token]');
    expect(redactLinkTokens(`POST https://europe-west6-x.cloudfunctions.net/publicApi/public/api/v1/file-transfer/${TOKEN}/view → 401`))
      .toBe('POST https://europe-west6-x.cloudfunctions.net/publicApi/public/api/v1/file-transfer/[token]/view → 401');
    expect(redactLinkTokens(`/public/file-transfer/${TOKEN}?x=1#y`)).toBe('/public/file-transfer/[token]?x=1#y');
  });

  it('leaves other URLs and undefined alone', () => {
    expect(redactLinkTokens('/private/file-transfer/T1')).toBe('/private/file-transfer/T1');
    // the short personal link /t/<token> — only as a path's first segment
    expect(redactLinkTokens('https://app.seeclub.org/t/k7m2p9qrstuvwxyz')).toBe('https://app.seeclub.org/t/[token]');
    expect(redactLinkTokens('http://localhost:4200/t/k7m2p9qrstuvwxyz?x=1')).toBe('http://localhost:4200/t/[token]?x=1');
    expect(redactLinkTokens('/t/k7m2p9qrstuvwxyz')).toBe('/t/[token]');
    expect(redactLinkTokens('navigate to /t/k7m2p9qrstuvwxyz')).toBe('navigate to /t/[token]');
    expect(redactLinkTokens('https://app.seeclub.org/assets/t/icon.svg')).toBe('https://app.seeclub.org/assets/t/icon.svg');
    expect(redactLinkTokens('/s/t/abc')).toBe('/s/t/abc');
    expect(redactLinkTokens(undefined)).toBeUndefined();
  });

  it('scrubs breadcrumb message and navigation/fetch data', () => {
    const b = scrubBreadcrumb({
      category: 'navigation', message: `to /public/file-transfer/${TOKEN}`,
      data: { from: '/private/home', to: `/public/file-transfer/${TOKEN}`, url: `https://h/public/api/v1/file-transfer/${TOKEN}/file` },
    });
    expect(JSON.stringify(b)).not.toContain(TOKEN);
    expect(b.data?.['from']).toBe('/private/home');
  });

  it('beforeSend scrubs request url, transaction and breadcrumbs', () => {
    vi.stubGlobal('location', new URL('https://app.seeclub.org/'));
    const event = {
      environment: 'production',
      request: { url: `https://app.seeclub.org/public/file-transfer/${TOKEN}` },
      transaction: `/public/file-transfer/${TOKEN}`,
      breadcrumbs: [{ category: 'fetch', data: { url: `https://h/public/api/v1/file-transfer/${TOKEN}` } }],
    } as unknown as ErrorEvent;
    const out = beforeSend(event, {});
    vi.unstubAllGlobals();
    expect(out).not.toBeNull();
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out?.request?.url).toBe('https://app.seeclub.org/public/file-transfer/[token]');
  });

  it('beforeSendTransaction scrubs the transaction name and span urls', () => {
    const event = {
      type: 'transaction', transaction: `/public/file-transfer/${TOKEN}`,
      spans: [{ description: `GET https://h/public/api/v1/file-transfer/${TOKEN}`, data: { url: `https://h/public/api/v1/file-transfer/${TOKEN}` } }],
    } as unknown as Parameters<typeof beforeSendTransaction>[0];
    expect(JSON.stringify(beforeSendTransaction(event))).not.toContain(TOKEN);
  });

  it('is wired into the Sentry options', () => {
    const o = buildSentryOptions(cfg, []);
    expect(o.beforeBreadcrumb).toBe(scrubBreadcrumb);
    expect(o.beforeSendTransaction).toBe(beforeSendTransaction);
  });
});

describe('guest link code scrubbing (spec 1.243)', () => {
  const CODE = 'Q7m2p9-qrstuv_wxyz23456789abcd';
  const GUEST = `/g/journal-1/${CODE}`;

  it('replaces the code of a guest link and keeps journal and query', () => {
    expect(redactLinkTokens(GUEST)).toBe('/g/journal-1/[token]');
    expect(redactLinkTokens(`${GUEST}?page=abc#top`)).toBe('/g/journal-1/[token]?page=abc#top');
    expect(redactLinkTokens(`https://app.example.ch${GUEST}`)).toBe('https://app.example.ch/g/journal-1/[token]');
    expect(redactLinkTokens(`http://localhost:4200${GUEST}?page=abc`)).toBe('http://localhost:4200/g/journal-1/[token]?page=abc');
    expect(redactLinkTokens(`capacitor://localhost${GUEST}/x`)).toBe('capacitor://localhost/g/journal-1/[token]/x');
  });

  it('replaces it inside a text, also in the message of the router', () => {
    expect(redactLinkTokens(`from ${GUEST} to ${GUEST}?page=b.`)).not.toContain(CODE);
    expect(redactLinkTokens(`NG04002: Cannot match any routes. URL Segment: 'g/journal-1/${CODE}/x'`)).not.toContain(CODE);
    expect(redactLinkTokens(`/auth/login?returnUrl=${GUEST}`)).not.toContain(CODE);
  });

  it('leaves other addresses alone', () => {
    for (const url of ['/private/g/a/b', 'https://tiles.example.org/default/g/3/2/1.jpg', '/g/journal-1', '/group/a/b', '/journal/g']) {
      expect(redactLinkTokens(url)).toBe(url);
    }
  });

  it('scrubs navigation and console breadcrumbs', () => {
    const navigation = scrubBreadcrumb({ category: 'navigation', data: { from: GUEST, to: `${GUEST}?page=abc` } });
    expect(navigation.data).toEqual({ from: '/g/journal-1/[token]', to: '/g/journal-1/[token]?page=abc' });
    const log = scrubBreadcrumb({ category: 'console', message: `x ${GUEST}`, data: { logger: 'console', arguments: ['x', GUEST, 7] } });
    expect(log.data?.['arguments']).toEqual(['x', '/g/journal-1/[token]', 7]);
    expect(JSON.stringify(log)).not.toContain(CODE);
  });

  it('beforeSend scrubs every part of an error that can carry the address', () => {
    vi.stubGlobal('location', new URL('https://app.example.ch/'));
    const url = `https://app.example.ch${GUEST}?page=abc`;
    const event = {
      environment: 'production', message: `at ${url}`, transaction: GUEST,
      request: { url, headers: { Referer: url, 'User-Agent': 'x' } },
      exception: { values: [{ value: `failed on ${url}`, stacktrace: { frames: [{ filename: url, abs_path: url, function: 'f' }] } }] },
      breadcrumbs: [{ category: 'navigation', data: { from: GUEST, to: `${GUEST}?page=abc` } }, { category: 'console', data: { arguments: [{ url }] } }],
      extra: { response: { url }, count: 2 },
      contexts: { trace: { data: { 'url.full': url } } },
    } as unknown as ErrorEvent;
    const out = beforeSend(event, {});
    vi.unstubAllGlobals();
    expect(JSON.stringify(out)).not.toContain(CODE);
    expect(out?.request?.url).toBe('https://app.example.ch/g/journal-1/[token]?page=abc');
    expect(out?.request?.headers?.['User-Agent']).toBe('x');
    expect(out?.extra?.['count']).toBe(2);
  });

  it('beforeSendTransaction scrubs the name, the referrer and the spans', () => {
    const url = `https://app.example.ch${GUEST}?page=abc`;
    const event = {
      type: 'transaction', transaction: GUEST, request: { url, headers: { Referer: url } },
      contexts: { trace: { data: { 'url.full': url } } },
      spans: [{ op: 'navigation', description: GUEST, data: { url, from: GUEST } }],
    } as unknown as Parameters<typeof beforeSendTransaction>[0];
    expect(JSON.stringify(beforeSendTransaction(event))).not.toContain(CODE);
  });
});

describe('URL query stripping (spec 1.162, home address in the geocoder query)', () => {
  const GEOCODE = 'https://maps.googleapis.com/maps/api/geocode/json?address=Seestrasse%201,%208000%20Z%C3%BCrich&key=k';
  const BARE = 'https://maps.googleapis.com/maps/api/geocode/json';

  it('strips query and fragment from fetch and xhr breadcrumb urls', () => {
    for (const category of ['fetch', 'xhr']) {
      const b = scrubBreadcrumb({ category, data: { method: 'GET', url: `${GEOCODE}#f`, status_code: 200 } });
      expect(b.data?.['url']).toBe(BARE);
      expect(JSON.stringify(b)).not.toContain('Seestrasse');
    }
  });

  it('leaves navigation breadcrumbs alone', () => {
    const b = scrubBreadcrumb({ category: 'navigation', data: { from: '/a?x=1', to: '/b' } });
    expect(b.data?.['from']).toBe('/a?x=1');
  });

  it('beforeSendTransaction strips span url keys and URLs in the description', () => {
    const event = {
      type: 'transaction', transaction: '/private/home',
      spans: [{
        op: 'http.client', description: `GET ${GEOCODE}`,
        data: { url: GEOCODE, 'http.url': GEOCODE, 'url.full': GEOCODE, 'http.method': 'GET' },
      }],
    } as unknown as Parameters<typeof beforeSendTransaction>[0];
    const out = beforeSendTransaction(event);
    expect(JSON.stringify(out)).not.toContain('Seestrasse');
    const span = out.spans?.[0];
    expect(span?.description).toBe(`GET ${BARE}`);
    expect(span?.data?.['url']).toBe(BARE);
    expect(span?.data?.['http.url']).toBe(BARE);
    expect(span?.data?.['url.full']).toBe(BARE);
  });

  it('drops query/fragment keys and scrubs every string in span and trace data', () => {
    const APOS = "https://h/geocode/json?address=Chemin%20de%20l'%C3%89glise%204&key=k";
    const event = {
      type: 'transaction', transaction: '/private/home',
      contexts: { trace: { data: { 'url.query': '?address=Seestrasse', 'http.fragment': '#x', other: `see ${GEOCODE}` } } },
      spans: [{
        op: 'http.client', description: `GET ${APOS}`,
        data: {
          url: APOS, 'http.query': 'address=Seestrasse', 'http.fragment': 'f', 'url.query': "address=l'%C3%89glise",
          'url.fragment': 'f', 'server.address': 'h', 'http.response.status_code': 200,
        },
      }],
    } as unknown as Parameters<typeof beforeSendTransaction>[0];
    const out = beforeSendTransaction(event);
    const json = JSON.stringify(out);
    expect(json).not.toContain('Seestrasse');
    expect(json).not.toContain('glise');
    const data = out.spans?.[0]?.data as Record<string, unknown>;
    for (const key of ['http.query', 'http.fragment', 'url.query', 'url.fragment']) expect(key in data).toBe(false);
    expect(data['server.address']).toBe('h');
    expect(data['http.response.status_code']).toBe(200);
    expect(out.spans?.[0]?.description).toBe('GET https://h/geocode/json');
    const trace = out.contexts?.trace?.data as Record<string, unknown>;
    expect('url.query' in trace).toBe(false);
    expect(trace['other']).toBe(`see ${BARE}`);
  });
});
