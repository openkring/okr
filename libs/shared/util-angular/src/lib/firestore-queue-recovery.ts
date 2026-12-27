import { firestoreCacheMode, requestFirestoreMemoryCache } from '@okr/shared-config';
import { captureMessage, flush } from '@sentry/angular';
import { onLog } from 'firebase/app';
import { isPageLeaving } from './chunk-load-error-handler';

/**
 * Recovery from a permanently failed Firestore AsyncQueue (SCS-4P).
 *
 * Firestore runs every operation on a single internal AsyncQueue. When any task on it
 * throws, the queue is marked failed FOREVER: `verifyNotFailed()` then throws
 * "INTERNAL ASSERTION FAILED: Unexpected state (ID: b815) … AsyncQueue is already failed"
 * on every subsequent enqueue, roughly once per watch-stream message. From that moment
 * Firestore is dead in the tab — no snapshot ever resolves again, spinners never clear,
 * and there is no supported way back: `terminate()` and `clearPersistence()` have to
 * enqueue too, so they fail as well. Only a page reload builds a fresh queue.
 *
 * The b815 assertion is therefore never the bug, only the flood. The original fault is
 * carried in its `CONTEXT.el` payload, and we have hit three of them:
 *
 * - Single-tab manager: a second tab could not take the exclusive IndexedDB lock, which
 *   failed the queue on startup. Fixed in 2026-08 by moving to the multi-tab manager
 *   (see FIRESTORE in @okr/shared-config) — which traded it for the next one.
 * - Multi-tab manager: "Cannot read properties of null (reading 'isCorePipeline')".
 *   `localStoreGetCachedTarget()` returns null when a targetId another tab advertises via
 *   localStorage is absent from this tab's IndexedDB target cache (tab handover, a
 *   primary-lease change, drifted stores). The `debugAssert(!!target, …)` that would catch
 *   it is compiled out of release builds, so the null reaches
 *   `targetIsPipelineTarget(null)` in the SDK's core/target.ts and throws. Still unguarded
 *   on firebase-js-sdk main as of @firebase/firestore 4.17.x, so no upgrade fixes it, and
 *   4.15.0 has the same latent null with a different message.
 * - Multi-tab manager: "Cannot read properties of undefined (reading 'query')" (SCS-N8,
 *   @firebase/firestore 4.16.0). Same handover, other path: when a tab becomes primary,
 *   `syncEngineApplyPrimaryState` → `synchronizeViewAndComputeSnapshot` dereferences a
 *   `queryView` that this tab's sync engine never registered.
 * - WebKit IndexedDB: "Attempt to open a cursor in database without an in-progress
 *   transaction" (KRING-Q / KRING-P, @firebase/firestore 12.16.0, native iOS app in
 *   WKWebView, iOS 18.7). Seen ~20 s after the app resumed from a 40-minute background
 *   suspension: WebKit had ended the IndexedDB transaction the SDK was still using, the SDK
 *   does not catch the UnknownError, and the queue fails. Not tab-manager related and not
 *   fixable from our side short of dropping the persistent cache; the reload recovered it.
 * - WebKit IndexedDB, persistently: "Attempt to iterate a cursor that doesn't exist" (KRING-W, native
 *   iOS app on /tracker). Every start failed again within 10–20 s, so the reload alone looped the app
 *   once a minute for over an hour. A second failure inside REPEAT_WINDOW_MS therefore restarts on
 *   the memory cache, which does not touch IndexedDB. "Attempt to delete range from database without
 *   an in-progress transaction" (KRING-1G) is the same fault on another call.
 *
 * All are SDK-internal and neither tab manager is safe, so recovery — not configuration —
 * is what actually protects the user. Matching the queue's own signals rather than the fault
 * covers whatever the next underlying fault turns out to be.
 */
const FIRESTORE_QUEUE_FAILED_RE = /FIRESTORE \([\d.]+\) INTERNAL ASSERTION FAILED/i;

/**
 * What the SDK logs at the moment the queue fails, from the one `catch` that sets the queue's
 * `failure`. The b815 assertion only follows with the NEXT enqueue, which on an idle page took 44 s
 * (KRING-Q). In between there is just the raw rejection, e.g. WebKit's "UnknownError: Attempt to
 * iterate a cursor that doesn't exist" (KRING-W), which says nothing about whose IndexedDB failed:
 * the Matrix chat store can reject with the same text. So match this log line, never the raw error.
 * firestore-queue-log.spec.ts checks it against the installed SDK.
 */
const FIRESTORE_QUEUE_FAILED_LOG = 'INTERNAL UNHANDLED ERROR';

/**
 * Tag on the recovery's own report. `beforeSend` drops everything while a recovery is in flight
 * EXCEPT events carrying this tag — otherwise it swallowed the very report this module exists to
 * send (SCS-4P and SCS-C3 have no "auto-reloading" event between them).
 */
export const FIRESTORE_QUEUE_FAILURE_TAG = 'firestoreQueueFailure';

/** sessionStorage key recording when we last auto-reloaded to recover a failed Firestore queue. */
export const FIRESTORE_QUEUE_RELOAD_KEY = 'okr-firestore-queue-reload-at';

/**
 * A failure this soon after a recovery reload means the reload did not help. On the persistent cache
 * we then reload once more, onto the memory cache; on the memory cache we do not reload at all.
 */
const REPEAT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

/** How long to wait for the report to leave the client before tearing the page down. */
const FLUSH_TIMEOUT_MS = 2000;

/** Extract a message from whatever shape the global handlers hand us. */
function messageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : '';
}

/** True when the error means Firestore's AsyncQueue has failed and the tab's Firestore is dead. */
export function isFirestoreQueueFailure(error: unknown): boolean {
  return FIRESTORE_QUEUE_FAILED_RE.test(messageOf(error));
}

/** Set once we trigger a recovery reload — the page is on its way out. */
let recoveryInFlight = false;

/**
 * True once a recovery reload has been triggered on this page. Sentry's `beforeSend` uses it
 * to drop the b815 flood: the failure is reported ONCE, explicitly, by `recoverFromFirestoreQueueFailure`,
 * and the dozens of identical assertions that follow it in the same second carry no extra
 * information. Without this, a single dead queue files an issue per watch-stream message.
 */
export function isFirestoreQueueRecoveryInFlight(): boolean {
  return recoveryInFlight;
}

/**
 * Recover from a failed Firestore AsyncQueue by reloading — onto the memory cache when the previous
 * recovery reload did not help.
 *
 * Reports the failure first (the raw events are suppressed from here on, and a silent
 * auto-reload would otherwise erase the only evidence that Firestore died), then reloads
 * so the user gets a working app instead of spinners that never clear.
 *
 * Returns true when `error` was a queue failure AND the reload was triggered — i.e. the
 * caller may treat the error as handled. Returns false for unrelated errors, while a recovery is
 * already under way, and for a repeat failure on the memory cache: nothing is left to try there, so
 * that case stays reportable rather than looping the page.
 */
export function recoverFromFirestoreQueueFailure(error: unknown): boolean {
  return isFirestoreQueueFailure(error) && recover(messageOf(error));
}

/** @param failure  the SDK's own description of the failure, for the report */
function recover(failure: string): boolean {
  if (typeof window === 'undefined') return false;
  // The dying page keeps asserting; those must not count as a failure of the NEXT start.
  if (recoveryInFlight) return false;
  const cache = firestoreCacheMode();
  let toMemory = false;
  try {
    // The `typeof` guard must live INSIDE the try, and so must every access: Chrome throws a
    // SecurityError on the mere `sessionStorage` property lookup when site data is blocked
    // for the origin — the same environment that already produced SCS-7N.
    if (typeof sessionStorage === 'undefined') return false;
    const lastReloadAt = Number(sessionStorage.getItem(FIRESTORE_QUEUE_RELOAD_KEY) ?? 0);
    if (Date.now() - lastReloadAt < REPEAT_WINDOW_MS) {
      if (cache !== 'persistent-multi-tab') return false;
      requestFirestoreMemoryCache();
      toMemory = true;
    }
    sessionStorage.setItem(FIRESTORE_QUEUE_RELOAD_KEY, String(Date.now()));
  } catch { return false; }

  recoveryInFlight = true;
  // Both the SDK's log line and the assertion (in its CONTEXT payload) embed the underlying fault,
  // and the raw event is dropped from here on, so keep the message verbatim rather than summarising it.
  captureMessage('Firestore AsyncQueue failed — auto-reloading', {
    level: 'error',
    tags: {
      [FIRESTORE_QUEUE_FAILURE_TAG]: 'true',
      firestoreCache: cache ?? 'unknown',
      firestoreMemoryFallback: String(toMemory),
    },
    extra: { assertion: failure.slice(0, 2000), url: window.location?.href },
  });
  // The reload tears the page down; without a flush the report never leaves the client.
  void flush(FLUSH_TIMEOUT_MS).catch(() => false).then(() => window.location.reload());
  return true;
}

/**
 * Recover from Firestore AsyncQueue failures wherever they surface.
 *
 * The b815 assertion is thrown from inside the SDK's own IndexedDB and stream callbacks, so
 * it reaches neither Angular's ErrorHandler nor any promise of ours — it arrives as a global
 * `error` event (SCS-4P's events all carry mechanism `auto.browser.global_handlers.onerror`).
 * `unhandledrejection` is covered too because the same `fail()` is reached from async SDK
 * paths, and which of the two fires depends on where in the queue the enqueue happened.
 *
 * The SDK's log line comes first, before either event, and normally starts the recovery; the events
 * remain as the fallback. `onLog` reaches only loggers that already exist: Firestore's does, because
 * @okr/shared-config imports `firebase/firestore` statically. It also holds ONE callback — a second
 * `onLog` call anywhere would replace this one.
 *
 * Call this BEFORE Sentry.init so these listeners run before Sentry's own global handlers
 * and the in-flight flag is already set when `beforeSend` reads it.
 */
export function registerFirestoreQueueRecovery(): void {
  if (typeof window === 'undefined') return;
  onLog(({ type, message }) => {
    if (type !== '@firebase/firestore' || !message.includes(FIRESTORE_QUEUE_FAILED_LOG)) return;
    // Firestore's own shutdown on `pagehide` can fail too; a reload would fight that navigation.
    // Should the page stay after all, the next assertion still recovers it.
    if (!isPageLeaving()) recover(message);
  }, { level: 'error' });
  window.addEventListener('error', (event) => {
    // `event.error` is absent for cross-origin script errors; fall back to the message.
    recoverFromFirestoreQueueFailure(event.error ?? event.message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    // preventDefault only silences the browser's own console report; Sentry's listener still
    // fires, which is why beforeSend checks the in-flight flag.
    if (recoverFromFirestoreQueueFailure(event.reason)) event.preventDefault();
  });
}
