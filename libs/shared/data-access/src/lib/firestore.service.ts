
/**
 * This service centralizes all access to Firestore database, making it easier to maintain and update.
 * The service manages subscriptions and cleanup and reduces the risk of stray Webchannel connections causing CORS errors in Safari.
 * It enforces isPlatformBrowser checks to ensure that Firestore operations are only performed in the browser environment (SSR-compatibility).
 * It also is injectable across components and other services, aligning with Angular's dependency injection system.
 * 
 * This service-based approach works with multiple stores calling searchData for different collections, because of:
 * - stateless searchData method
 * - Firestore client SDK (firebase/firestore) and collectionData Observable which handle concurrent real-time updates. Each collectionData call
 *   establishes its own Webchannel listener (or long polling in Safari), managed by the SDK.
 * - Subscription Management: each store or component subscribing to searchData's Observable manages its own subscription lifecycle.
 *   As long as subscriptions are properly managed (e.g., unsubscribed on component destruction), there should be no issues with multiple stores.
 * - Injection Context: the singleton service resolves the NG0203 error (CORS) by injecting PLATFORM_ID in the consturctor
 *   ensuring all calls to searchData are made in the browser context.
 * - Safari CORS fix: Firestore initialization in firestore.ts checks for Safari browser and uses long polling instead of WebSockets.
 * 
 * Concerns:
 * - Share Observables: Use RxJS’s shareReplay to cache and share query results for identical searchData calls, reducing redundant Firestore listeners.
 * - Centralized Subscription Cleanup: Provide a method in FirestoreService to manage subscriptions, simplifying cleanup in stores/components.
 * - Error Handling: Add robust error handling to searchData to catch and log Firestore errors, aiding debugging (e.g., CORS or permission issues).
 * 
 */
import { inject, Injectable, PLATFORM_ID } from '@angular/core';
import { ToastController } from '@ionic/angular';
import { captureMessage } from '@sentry/angular';
import { arrayRemove, collection, deleteDoc, doc, getCountFromServer, getDoc, getDocFromServer, getDocs, getDocsFromServer, query, runTransaction, setDoc, Transaction, updateDoc, waitForPendingWrites, WriteBatch, writeBatch } from 'firebase/firestore';
import type { FieldPath, Query } from 'firebase/firestore';
import { collectionData, docData, fromRef } from 'rxfire/firestore';
import { catchError, concat, defer, delay, distinctUntilChanged, firstValueFrom, from, map, MonoTypeOperatorFunction, Observable, of, race, ReplaySubject, retry, share, startWith, Subject, switchMap, tap, timer } from 'rxjs';

import { attestAppCheck, AUTH, ENV, FIRESTORE, isAttested, isFirestoreInitializedCheck, requestFirestoreStreamRestartInOtherTabs, type AppCheckOutcome } from '@okr/shared-config';
import { OkrModel, CommentCollection, CommentModel, DbQuery, PageCollection, PersonCollection, PersonModel, SectionCollection, UserModel } from "@okr/shared-models";
import { auditDelete, type BadgeSourceMeta, canWriteTenant, debugData, debugMessage, generateRandomString, getDeletePatch, getFullName, getQuery, isBrowser, offlineDocs$, removeKeyFromOkrModel, removeUndefinedFields, SYSTEM_TENANT } from '@okr/shared-util-core';
import { TOAST_LENGTH } from '@okr/shared-constants';
import { I18nService } from "@okr/shared-i18n";

import { createComment } from '@okr/comment-util';

import { PFX } from "./scope";
import { firestoreSubscriptionMonitor } from './firestore-subscription-monitor';

/** Collections whose documents a member can save on the device («Offline gespeichert» → «Seiten»). */
const OFFLINE_DOC_COLLECTIONS: readonly string[] = [PageCollection, SectionCollection];

/**
 * A `createModel` call named a document id that is already taken. Its own error type so the catch
 * block can tell it apart from a network or rules failure: this one is never retryable and always
 * means the caller's id is wrong, stale, or recycled.
 */
export class DocumentExistsError extends Error {
  constructor(public readonly path: string) {
    super(`Document ${path} already exists — createModel refuses to overwrite it. `
        + `Pass allowOverwrite when replacing it is genuinely intended.`);
    this.name = 'DocumentExistsError';
  }
}

/** A write decided by {@link FirestoreService.writeChecked}; `key` is the document that is written. */
export type CheckedWrite<T extends OkrModel> =
  /** A new document, as `createModel` with an okey: never written over an existing one. */
  | { kind: 'create'; key: string; model: T }
  /** Merged into the document, as `updateModel`. */
  | { kind: 'update'; key: string; model: T }
  /** The tenant's own copy, replaced as a whole; the tenant is removed from `original` when that lists it, as `forkModel`. */
  | { kind: 'fork'; key: string; model: T; original: string };

/** `refuse` is an answer for the caller (`reason`); `fail` is a failed save (error toast). */
export type CheckedDecision<T extends OkrModel, R> = CheckedWrite<T> | { kind: 'refuse'; reason: R } | { kind: 'fail'; message: string };

/**
 * `sent` is the document as it was sent (without `okey`).
 * - `written`  it is on the server; `kind` is the write that was sent
 * - `refused`  the callback refused
 * - `offline`  the server could not be read, or the sign-in could not be refreshed. With `sent`: it is not known whether that was written
 * - `failed`   not written (error toast shown); also when the session has ended. With `sent`: it was not there when read afterwards, but it was sent
 */
export type CheckedWriteResult<T extends OkrModel, R> =
  | { status: 'written'; key: string; sent: T; kind: CheckedWrite<T>['kind'] }
  | { status: 'refused'; reason: R }
  | { status: 'offline'; sent?: T }
  | { status: 'failed'; sent?: T };

/** Toasts of {@link FirestoreService.writeChecked}, already resolved. */
export interface CheckedWriteMessages { createConfirm: string; createError: string; updateConfirm: string; updateError: string }

/** Ends a transaction without a write (and without a retry). */
class CheckedWriteRefusal extends Error {
  constructor(public readonly reason: unknown) {
    super('refused');
    this.name = 'CheckedWriteRefusal';
  }
}

/**
 * The ID token cannot be had (see {@link FirestoreService.writeChecked}). On purpose not a `FirebaseError`: the transaction runner
 * throws on an `auth/…` code inside its own error handler, and the transaction then never settles.
 */
class SignInError extends Error {
  constructor(public readonly ended: boolean, cause: unknown) {
    super('the ID token cannot be refreshed', { cause });
    this.name = 'SignInError';
  }
}

/** The session has ended (Firebase Auth signs the user out): saving again does not help. Any other failure may be transient. */
const SESSION_ENDED = ['auth/user-token-expired', 'auth/user-disabled', 'auth/user-not-found', 'auth/invalid-user-token'];

function signInError(cause: unknown): SignInError {
  return new SignInError(SESSION_ENDED.includes((cause as { code?: string } | null)?.code ?? ''), cause);
}

/** A commit that failed with one of these was not applied. */
const NOT_APPLIED = ['permission-denied', 'unauthenticated', 'invalid-argument', 'not-found', 'already-exists', 'failed-precondition', 'resource-exhausted', 'out-of-range', 'unimplemented'];

@Injectable({
  providedIn: 'root'
})
export class FirestoreService {
  private readonly env = inject(ENV);
  public readonly firestore = inject(FIRESTORE);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly toastController = inject(ToastController);
  private readonly queryCache = new Map<string, Observable<unknown>>();
  /** One entry per cached searchData query: how refreshCollection re-opens its listener. */
  private readonly queryRestarts = new Map<string, { collectionName: string; queryRef: Query; restart$: Subject<void> }>();
  /** > 0 while a bulk import runs: no «erstellt»/«geändert» comment per written document. */
  private autoCommentMute = 0;
  private readonly docCache = new Map<string, Observable<unknown>>();
  private readonly i18nService = inject(I18nService);
  private readonly auth = inject(AUTH);

  // i18n
  protected readonly i18n = this.i18nService.translateAll({
    comment_initial_conf: PFX + 'comment.initial.conf',
    comment_update_conf: PFX + 'comment.update.conf',
  })
  
  /**
   * Report an async error from an open real-time listener.
   *
   * Rule-gated listeners stay open across sign-out: signOut() revokes the token and the server
   * then terminates every one of them at once with PERMISSION_DENIED. That is expected teardown,
   * not a fault — reporting it at error level buried genuine failures under a burst of logout
   * noise. Demote exactly that case (permission-denied AND nobody signed in) to debug; everything
   * else — including a permission error while a user IS signed in, which is a real rules/query
   * defect — keeps its console.error.
   * @param context the call site, e.g. `searchData(persons)`
   * @param err the error emitted by the stream
   */
  /**
   * How often a denied listener is re-attempted after refreshing the App Check token.
   * Two is enough to survive a resume; beyond that the denial is not about the token.
   */
  private static readonly DENIAL_RETRIES = 2;

  /**
   * How long the budget above lasts. A resume incident burns its retries within a second or two,
   * so a denial arriving later than this belongs to a NEW incident and gets a fresh budget. This
   * replaces `resetOnSuccess`, which was unbounded: Firestore re-raises the cached snapshot on
   * every resubscription, so a permanently denied listener emitted (reset), errored, retried and
   * emitted again forever — one console line per collection per loop, at full speed.
   */
  private static readonly DENIAL_WINDOW_MS = 60_000;

  /**
   * Minimum spacing between two re-attempts. `ensureAppCheckToken()` returns immediately when the
   * cached token is still valid or App Check is unregistered, so without this the retry is a hot
   * loop rather than a recovery.
   */
  private static readonly DENIAL_BACKOFF_MS = 1_000;

  /** How long refreshCollection waits for the server before it leaves the open listeners alone. */
  private static readonly REFRESH_PROBE_MS = 8_000;

  /**
   * When a listener denied while signed in is re-attached once more, AFTER the fast budget above
   * is spent — one entry per slow re-attempt, then it gives up for good.
   *
   * The fast budget is about an expired token and is spent within two seconds. Some denials clear
   * later: on 2026-10-07 a second app window, started right after a site-data wipe, had every
   * listener denied at once (its own users/{uid} included); the fast retries were gone before the
   * cause cleared, every stream completed with its fallback, and nothing ever subscribed again —
   * the window sat signed-in-but-empty until a manual reload. Each slow re-attempt starts with a
   * fresh fast budget. A genuine rules defect costs three extra round trips over six minutes.
   */
  private static readonly DENIAL_SLOW_RETRY_MS = [15_000, 60_000, 300_000];

  /**
   * Re-attach an open listener that the server killed with PERMISSION_DENIED **while a user is
   * still signed in** — the App-Check-expiry-on-resume case.
   *
   * App Check is ENFORCED on Firestore here and its token is refreshed by a timer, which is
   * exactly what a backgrounded tab does not get (Safari/WebKit suspend timers in hidden tabs,
   * see `ensureAppCheckToken`). A tab that has been away for a while therefore wakes holding an
   * expired token, and the backend terminates EVERY open listener at once. `ensureAppCheckToken`
   * already protects resume-time WRITES; reads had no equivalent, so the whole app came back with
   * dead listeners: `catchError` below turns each one into a completed empty stream, and since
   * nothing re-subscribes, every list stays empty and every console fills with one
   * permission-denied line per collection until the user reloads the page.
   *
   * So: refresh the token, then resubscribe. The budget is per INCIDENT rather than per listener
   * lifetime (see {@link DENIAL_WINDOW_MS}), so a long-lived stream survives many resumes without
   * ever retrying without end.
   *
   * Deliberately NOT retried:
   * - denied while signed OUT — that is sign-out teardown ({@link reportStreamError}); retrying
   *   would re-open listeners the user just abandoned.
   * - anything that is not `permission-denied` — transport errors are the SDK's to retry.
   *
   * A genuine rules/query defect is also `permission-denied` while signed in and therefore costs
   * {@link DENIAL_RETRIES} extra round trips before it surfaces. That is the accepted price: the
   * two cases are indistinguishable from the client, and a defect surfaces on the very next
   * subscription anyway.
   *
   * @param context the call site, e.g. `searchData(persons)`
   */
  private recoverFromTokenDenial<T>(context: string): MonoTypeOperatorFunction<T> {
    return (source: Observable<T>) => defer(() => {
      // Per-subscription incident state. The budget is time-scoped rather than emission-scoped:
      // an emission proves nothing here, because a denied listener still replays its cached
      // snapshot on every resubscription.
      let attempts = 0;
      let lastDenialAt = 0;

      return source.pipe(
        retry<T>({
          delay: (err) => {
            if ((err as { code?: string } | null)?.code !== 'permission-denied' || !this.auth.currentUser) {
              throw err;   // not ours — hand it to catchError unchanged
            }
            const now = Date.now();
            if (now - lastDenialAt > FirestoreService.DENIAL_WINDOW_MS) attempts = 0;   // new incident
            lastDenialAt = now;
            if (++attempts > FirestoreService.DENIAL_RETRIES) {
              throw err;   // budget spent — this denial is not about the token
            }
            // forceRefresh, like the write path in `retryWriteOnDenial`: without it
            // `ensureAppCheckToken()` returns the CACHED token — the very token the backend just
            // rejected — and the retry goes out with it unchanged. The cache is valid by the
            // client's own clock (or the SDK would have refreshed it), so only a forced
            // attestation can actually change the outcome.
            // In a secondary tab of the multi-tab cache that changes nothing: the listener rides on
            // the PRIMARY tab's stream and its token, so that tab has to restart (throttled, see
            // firestore-tab-recovery.ts in @okr/shared-config).
            requestFirestoreStreamRestartInOtherTabs(context);
            return from(attestAppCheck(undefined, true)).pipe(
              tap((outcome) => {
                if (isAttested(outcome)) {
                  console.debug(`FirestoreService.${context}: listener denied, App Check token ${outcome}, retrying (attempt ${attempts}).`);
                } else {
                  // NOT a refresh. Saying "refreshing the token" here sent a real investigation
                  // down the wrong path: bka-app was missing `registerAppCheck()` in its main.ts,
                  // so `ensureAppCheckToken()` returned false immediately and the recovery was a
                  // no-op — while the log claimed a refresh. A denial that survives this is a
                  // configuration fault, not a transient one.
                  console.warn(`FirestoreService.${context}: listener denied and App Check could NOT attest — no token was obtained (attempt ${attempts}). App Check is unregistered (registerAppCheck() missing in main.ts), blocked by the browser, or the attestation timed out.`);
                }
              }),
              delay(FirestoreService.DENIAL_BACKOFF_MS),
            );
          },
        }),
      );
    });
  }

  /**
   * Settle a failed listener with its fallback value — and, for a denial while signed in, keep
   * trying to bring it back (see {@link DENIAL_SLOW_RETRY_MS}).
   *
   * The fallback goes out at once either way: consumers (rxResource, the boot gates) must never
   * hang on a stream that is merely waiting for a re-attempt. A later success simply emits the
   * real value after it, which is what lets `AppStore.isDegradedSession` heal itself.
   *
   * `evict` runs only when the stream ends for good, so the shared listener stays cached (and
   * de-duplicated) while it is still recovering.
   *
   * @param context the call site, e.g. `searchData(persons)`
   * @param fallback what consumers see while the listener is failed
   * @param evict drops the cache entry once the stream is finished
   */
  private settleFailedListener<T>(context: string, fallback: T, evict: () => void): MonoTypeOperatorFunction<T> {
    return (source: Observable<T>) => defer(() => {
      let slowAttempts = 0;
      const settle = (err: unknown, caught: Observable<T>): Observable<T> => {
        this.reportStreamError(context, err);
        const signedInDenial = (err as { code?: string } | null)?.code === 'permission-denied' && !!this.auth.currentUser;
        const wait = signedInDenial ? FirestoreService.DENIAL_SLOW_RETRY_MS[slowAttempts] : undefined;
        if (wait === undefined) {
          evict();
          return of(fallback);
        }
        slowAttempts++;
        console.debug(`FirestoreService.${context}: listener still denied, re-attaching in ${wait / 1000} s (slow attempt ${slowAttempts}).`);
        // `caught` is this very pipe: resubscribing it re-opens the listener behind the fast
        // token recovery, and lands back here (same counter) if it is denied again.
        return concat(of(fallback), timer(wait).pipe(switchMap(() => caught)));
      };
      return source.pipe(catchError(settle));
    });
  }

  /**
   * Retry a WRITE once that the backend rejected with PERMISSION_DENIED, after forcing a fresh
   * App Check token.
   *
   * {@link recoverFromTokenDenial} gave READS this recovery; writes only had the pre-flight in
   * `ensureAppCheckToken()`, which returns immediately when a token is cached. A cached token the
   * backend no longer accepts (a mobile tab woken from suspension, clock skew) therefore passed the
   * pre-flight and the write was denied outright — no retry, no toast, just a Sentry warning and a
   * lost audit entry (SCS-8N: the `auth/login` activity written on the login page).
   *
   * Deliberately once, and deliberately without a backoff: the forced attestation round trip IS the
   * spacing, and a second denial after a freshly minted token is not about the token.
   *
   * @param context the call site, e.g. `createModel(activities/abc)`
   * @param write the write to run; it is re-run unchanged on the retry (writes here are idempotent
   *        `setDoc`/`updateDoc`s on an id that is already fixed)
   */
  private async writeWithTokenDenialRetry(context: string, write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (ex) {
      if ((ex as { code?: string } | null)?.code !== 'permission-denied') throw ex;
      // Evaluate the result instead of announcing a refresh that may never have happened. The read
      // path learned this the hard way (bka-app was missing `registerAppCheck()`, so the recovery
      // was a no-op while the log claimed a refresh); the write path claimed the same thing and its
      // Sentry report — the ONLY trace a suppressed write leaves — did not record which case it was.
      // SCS-8M sat unclassifiable for that reason: its rules were verified to ALLOW the payload, so
      // the denial was attestation all along, but nothing in the ticket could say so.
      const outcome = await attestAppCheck(undefined, true);
      if (isAttested(outcome)) {
        console.debug(`FirestoreService.${context}: write denied, App Check token ${outcome}, retrying once.`);
      } else {
        console.warn(`FirestoreService.${context}: write denied and App Check could NOT attest — no token was obtained. App Check is unregistered (registerAppCheck() missing in main.ts), blocked by the browser, or the attestation timed out.`);
      }
      try {
        await write();
      } catch (retryEx) {
        // Carry the attestation outcome to `reportSilentWriteFailure`, which is the only observer
        // left once the toast is suppressed.
        if (retryEx && typeof retryEx === 'object') {
          (retryEx as { appCheckOutcome?: AppCheckOutcome }).appCheckOutcome = outcome;
        }
        throw retryEx;
      }
    }
  }

  private reportStreamError(context: string, err: unknown): void {
    if ((err as { code?: string } | null)?.code === 'permission-denied' && !this.auth.currentUser) {
      console.debug(`FirestoreService.${context}: listener closed by sign-out.`);
      return;
    }
    // A failed AsyncQueue (the b815 assertion) reaches every open listener's error callback, and each
    // filed its own `unknown` ticket of the same dead queue (KRING-S/T/V). Leave it to
    // registerFirestoreQueueRecovery() (@okr/shared-util-angular), which reports it once and reloads.
    if (FirestoreService.isQueueFailure(err)) {
      console.debug(`FirestoreService.${context}: listener stopped by a failed Firestore queue.`);
      return;
    }
    console.error(`FirestoreService.${context} stream error:`, err);
    const code = (err as { code?: string } | null)?.code ?? 'unknown';
    if (!FirestoreService.isReportableStreamError(code)) return;
    // Once per call site and session: a failed listener is rebuilt on every subscription, and a
    // missing index fails each of them the same way.
    const title = `FirestoreService.${FirestoreService.groupingTitle(context)} stream error: ${code}`;
    if (this.reportedStreamErrors.has(title)) return;
    this.reportedStreamErrors.add(title);
    captureMessage(title, {
      level: 'error',
      tags: { firestoreCode: code },
      // The SDK message of a missing index carries the console link that creates it.
      extra: { context, detail: (err as Error | null)?.message },
    });
  }

  /**
   * The SDK's "AsyncQueue failed" assertion — same pattern as `isFirestoreQueueFailure` in
   * @okr/shared-util-angular, which this lib cannot import (util-angular depends on data-access).
   */
  private static isQueueFailure(err: unknown): boolean {
    const message = (err as { message?: unknown } | null)?.message;
    return typeof message === 'string' && /FIRESTORE \([\d.]+\) INTERNAL ASSERTION FAILED/i.test(message);
  }

  /** Stream errors already sent to Sentry in this session, by issue title. */
  private readonly reportedStreamErrors = new Set<string>();

  /**
   * Is this failed listener worth a Sentry issue?
   *
   * The stream operators turn every failure into a fallback value (`[]`, `undefined`), so the
   * consumer renders «nothing found» and the only trace is a console line, which never reaches
   * Sentry. A query that needs a composite index nobody deployed (`failed-precondition`) failed
   * that way in production for the section picker's `websites` query (SCS-M4 breadcrumbs,
   * 2026-11-28) and was found by accident.
   *
   * Left out are the codes that heal themselves or are not ours to fix:
   * - `permission-denied` — sign-out teardown, or the resume-time App Check expiry that
   *   {@link recoverFromTokenDenial} and {@link settleFailedListener} already retry.
   * - transport and server load (`unavailable`, `deadline-exceeded`, `resource-exhausted`,
   *   `aborted`, `cancelled`) and `unauthenticated` (a session ending).
   *
   * Everything else — `failed-precondition`, `invalid-argument`, `internal`, a plain JS error
   * thrown inside the pipe (`unknown`) — is a defect in the query or the code.
   */
  private static isReportableStreamError(code: string): boolean {
    return !FirestoreService.SELF_HEALING_STREAM_CODES.has(code);
  }

  private static readonly SELF_HEALING_STREAM_CODES: ReadonlySet<string> = new Set([
    'permission-denied', 'unavailable', 'deadline-exceeded', 'resource-exhausted', 'aborted', 'cancelled', 'unauthenticated',
  ]);

  /**
   * Report a write that failed WITHOUT a user-facing toast.
   *
   * A suppressed write is invisible by definition: the user is never told and the console line
   * dies with the tab. Sentry is therefore the ONLY place such a failure can still be observed,
   * and the Firestore error code is the whole diagnosis — `permission-denied` on a rule-satisfying
   * write means App Check (ENFORCED on Firestore here) rejected the request, typically because a
   * backgrounded tab woke with an expired token; `unavailable` means transport.
   *
   * Not every such failure is a ticket, though: {@link isReportableWriteFailure} keeps the ones we
   * can act on and drops the resume-time App Check denials, which repair themselves. And the title
   * is stripped of the document id ({@link groupingTitle}) so the survivors group into one issue
   * per call site instead of one per document.
   *
   * Writes that DO toast are deliberately not reported: the user sees them and can report them,
   * and mirroring every one into Sentry would drown the silent ones this exists for.
   * @param context the call site, e.g. `createModel(sessions/abc)`
   * @param ex the rejection from the Firestore SDK
   */
  private reportSilentWriteFailure(context: string, ex: unknown): void {
    const code = (ex as { code?: string } | null)?.code ?? 'unknown';
    // What the forced attestation in `writeWithTokenDenialRetry` actually did — see
    // {@link AppCheckOutcome}. `n/a` is a denial that never reached the retry, or a different
    // error code entirely.
    const appCheck = (ex as { appCheckOutcome?: AppCheckOutcome } | null)?.appCheckOutcome ?? 'n/a';
    if (!FirestoreService.isReportableWriteFailure(code, appCheck)) {
      console.debug(`FirestoreService.${context}: write denied, App Check ${appCheck} — not reported (self-healing).`);
      return;
    }
    captureMessage(`FirestoreService.${FirestoreService.groupingTitle(context)} failed silently: ${code}`, {
      level: 'warning',
      tags: { firestoreCode: code, appCheck },
      extra: { context, detail: (ex as Error | null)?.message },
    });
  }

  /**
   * Is this silent write failure worth a Sentry issue?
   *
   * A `permission-denied` write has two very different causes and only one of them is a bug we can
   * act on. When the forced attestation could not mint a token (`unavailable`) or never ran
   * (`cooldown`, `cached`, `n/a`), the denial is App Check enforcement on a tab that woke from
   * suspension without network or without a timer — the browser's doing, not ours, and every
   * caller on this path writes state that the next write or a server-side sweep repairs. Those
   * produced a steady drip of unactionable tickets (SCS-8M, ignored after 32 events; SCS-9W and
   * KWA-4, which were triaged as rules defects and were not).
   *
   * What stays reportable:
   * - `refreshed` — the backend rejected a token minted seconds earlier, so the rules or the
   *   payload really are wrong.
   * - `unregistered` — `registerAppCheck()` is missing from that app's main.ts. Silencing this one
   *   would hide a bootstrap fault that denies EVERY write, which is exactly how bka-app shipped.
   * - any other Firestore error code (`unavailable`, `not-found`, …): unrelated to attestation.
   */
  private static isReportableWriteFailure(code: string, appCheck: AppCheckOutcome | 'n/a'): boolean {
    if (code !== 'permission-denied') return true;
    return appCheck === 'refreshed' || appCheck === 'unregistered';
  }

  /**
   * Strip the document id out of the issue title so one failing call site is ONE Sentry issue.
   *
   * The title carries the full path (`updateModel(sessions/gh1rp9ew6jjnkf60s0cn)`), and Sentry
   * fingerprints a `captureMessage` by its text — so a per-session-id path opened a brand-new
   * issue per occurrence (three separate `createModel(sessions/…)` tickets in 20 days, plus
   * SCS-9W and KWA-4 for the update half). The full path stays in `extra.context`.
   */
  private static groupingTitle(context: string): string {
    return context.replace(/\(([^/()]+)\/[^()]+\)/, '($1/…)');
  }

  private okrError(toastController: ToastController | undefined, message: string, isDebugMode = false): undefined {
    if (isDebugMode) console.error(message);
    if (toastController) this.okrShowToast(toastController, message);
    return undefined;
  }

  private async okrShowToast(toastController: ToastController, message: string): Promise<void> {
    const _toast = await toastController.create({ message, duration: TOAST_LENGTH });
    _toast.present();
  }

  /**
   * Save a model as a NEW Firestore document.
   *
   * Without an okey the document id is generated and a collision is impossible. WITH an okey the
   * caller is naming an id, and this method refuses to write over a document that is already
   * there: the write runs in a transaction that checks existence first and fails with
   * `DocumentExistsError` instead. `allowOverwrite` opts back into upsert semantics.
   *
   * It used to be an unconditional `setDoc`, which made a mistyped or recycled id a silent, total
   * replacement — and because line ~330 also resets `tenants` to the current tenant, it could drop
   * a cross-tenant allocation on the way. That is not theoretical: on 2026-08-23 a hand-minted
   * person id was recycled and `persons/p_schaller_darinka` spent 18 days holding somebody else's
   * record, with no error anywhere. The Admin-SDK seed scripts already use `.create()` for exactly
   * this reason (see scripts/seed-diary-aliases.mjs); the web SDK has no `create()`, so the
   * transaction below is the equivalent.
   *
   * @param collectionName the name of the Firestore collection to create the model in
   * @param model the data to save. If its okey is set it is used as the document id, otherwise a
   *        random one is generated.
   * @param suppressErrorToast when true, a failed write does NOT pop a user-facing toast (it is
   *        still logged to the console). Use for best-effort background writes (e.g. audit logs)
   *        whose failure must never surface to the user.
   * @param allowOverwrite when true, an okey that already exists is overwritten rather than
   *        refused. Only for genuinely content-addressed or deterministic-by-design ids where
   *        re-writing the same document is the intended behaviour — a duplicate upload keyed by
   *        file hash, a diary entry keyed by author+date. Never pass it to silence an error.
   * @return a Promise of the key of the newly stored model, or undefined if the write failed
   */
  /**
   * Runs `work` without the automatic «erstellt»/«geändert» comment that a write with a
   * currentUser leaves on its document. For bulk imports only: the vCard import of 2026-11-15
   * wrote 25'000 such comments in one run. Nests; the mute ends when the outermost call does.
   */
  public async withoutAutoComments<T>(work: () => Promise<T>): Promise<T> {
    this.autoCommentMute++;
    try {
      return await work();
    } finally {
      this.autoCommentMute--;
    }
  }

  public async createModel<T extends OkrModel>(
    collectionName: string,
    model: T,
    confirmMessage?: string,
    errorMessage?: string,
    currentUser?: UserModel,
    suppressErrorToast = false,
    allowOverwrite = false
  ): Promise<string | undefined>
  {
    // ensure that the method is only called in the browser context; return undefined in SSR context
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.createModel: This method can only be called in the browser context.', true);
    }

    if (!model) {
      return this.okrError(undefined, 'FirestoreService.createModel: model is mandatory.', true);
    }
      
    // An okey the caller chose deliberately; everything else gets a fresh random id. The test is
    // `!key`, not `key?.length === 0`: a model read back from Firestore can arrive without the
    // field at all (models are plain objects on read, defaults do not apply), and an `undefined`
    // okey used to slip past the length check straight into the path `<collection>/undefined`.
    const namedByCaller = (model.okey ?? '').length > 0;
    const key = namedByCaller ? model.okey : generateRandomString(20);
    const path = `${collectionName}/${key}`;
    const ref = doc(this.firestore, path);

    // we delete the okey from the model because we don't want to store it in the database (ref.id is available instead)
    const persistedModel = removeKeyFromOkrModel(model);
    persistedModel.tenants = [this.env.tenantId];   // ensure that the tenant is set

    // structuredClone converts the custom object to a pure JavaScript object (e.g. arrays). It runs
    // inside the write callback because writeWithTokenDenialRetry may invoke it a second time.
    const guardExisting = namedByCaller && !allowOverwrite;
    const write = guardExisting
      ? () => runTransaction(this.firestore, async (transaction) => {
          const existing = await transaction.get(ref);
          if (existing.exists()) throw new DocumentExistsError(path);
          transaction.set(ref, structuredClone(persistedModel));
        })
      : () => setDoc(ref, structuredClone(persistedModel));

    try {
      await this.writeWithTokenDenialRetry(`createModel(${collectionName}/${ref.id})`, write);
      if (confirmMessage) {
        await this.okrShowToast(this.toastController, confirmMessage);
      }
      if (currentUser && this.autoCommentMute === 0) {
        debugMessage(`FirestoreService.createModel(${collectionName}/${ref.id}) -> OK`, currentUser);
        const comment = createComment(currentUser.okey, getFullName(currentUser.firstName, currentUser.lastName), this.i18n.comment_initial_conf(), collectionName + '.' +ref.id, this.env.tenantId);
        await this.saveComment(comment);
      }
      return Promise.resolve(ref.id);
    }
    catch (ex) {
      console.error(`FirestoreService.createModel(${collectionName}/${ref.id}) -> ERROR:`, ex);
      if (ex instanceof DocumentExistsError) {
        // Always ticketed, even when the toast is suppressed: this is the failure mode that used
        // to leave no trace at all, and the caller's id is now demonstrably wrong or stale.
        captureMessage(`FirestoreService.createModel refused to overwrite ${path}`, {
          level: 'warning',
          tags: { firestoreCode: 'already-exists', collection: collectionName },
          extra: { path },
        });
      } else if (suppressErrorToast) {
        this.reportSilentWriteFailure(`createModel(${collectionName}/${ref.id})`, ex);
      }
      const message = errorMessage ? errorMessage : `Could not create model ${collectionName}/${ref.id} in the database.`;
      return this.okrError(suppressErrorToast ? undefined : this.toastController, message);
    }
  }

  /**
   * Creates many models in a single batched write — for seeding (chart of accounts, VAT codes, ...)
   * where createModel() in a loop would fire one toast and one comment per document.
   * Firestore caps a batch at 500 writes; larger lists are committed in chunks.
   * @param collectionName The name of the collection.
   * @param models The models to write. A model with an okey keeps it (re-seeding overwrites).
   * @param errorMessage Optional error message to show in a toast if the write fails.
   * @return true if all writes were committed.
   */
  public async createModels<T extends OkrModel>(collectionName: string, models: T[], errorMessage?: string): Promise<boolean> {
    if (!isBrowser(this.platformId)) {
      this.okrError(undefined, 'FirestoreService.createModels: This method can only be called in the browser context.', true);
      return false;
    }

    try {
      for (let i = 0; i < models.length; i += 500) {
        const batch = this.getBatch();
        for (const model of models.slice(i, i + 500)) {
          const key = model.okey?.length > 0 ? model.okey : generateRandomString(20);
          const persistedModel = removeKeyFromOkrModel(model);
          persistedModel.tenants = [this.env.tenantId];
          batch.set(doc(this.firestore, `${collectionName}/${key}`), structuredClone(persistedModel));
        }
        await batch.commit();
      }
      return true;
    }
    catch (ex) {
      console.error(`FirestoreService.createModels(${collectionName}, ${models.length}) -> ERROR:`, ex);
      this.okrError(this.toastController, errorMessage ?? `Could not create ${models.length} models in ${collectionName}.`);
      return false;
    }
  }

  /**
   * Stores a document in Firestore.
   * Use this method to save any data other than a OkrModel. For saving a OkrModel, use createModel()
   * @param collectionName The name of the collection.
   * @param key The document ID (optional). If this is not set, a new random document ID will be generated.
   * @param data The data to write.
   * @param confirmMessage Optional confirmation message to show in a toast after successful write.
   * @return The document ID or undefined if the operation failed.
   */
  public async createObject<T>(
    collectionName: string, 
    key: string | undefined, 
    data: T, 
    confirmMessage?: string,
    errorMessage?: string,
  ): Promise<string | undefined> 
  {
    // ensure that the method is only called in the browser context; return undefined in SSR context
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.createObject: This method can only be called in the browser context.', true);
    }
    if (collectionName?.length === 0) {
      return this.okrError(undefined, 'FirestoreService.createObject: collectionName is mandatory.', true);
    }
    // if key is not set, we auto-generate a random key for the document ID in firestore.
    if (key?.length === 0) key = generateRandomString(20);
    const path = `${collectionName}/${key}`;
    const ref = doc(this.firestore, path);

    try {
      // we need to convert the custom object to a pure JavaScript object (e.g. arrays)
      await setDoc(ref, JSON.parse(JSON.stringify(data)));
      if (confirmMessage) {
        await this.okrShowToast(this.toastController, confirmMessage);
      }
      return Promise.resolve(ref.id);
    }
    catch (ex) {
      console.error(`FirestoreService.createObject(${collectionName}/${ref.id}) -> ERROR:`, ex);
      const message = errorMessage ? errorMessage : `Could not create object ${collectionName}/${ref.id} in the database.`;      
      return this.okrError(this.toastController, message);
    }
  }

  /**
   * Shared, cached docData listener for a single document — the readModel/readObject twin of
   * searchData's queryCache.
   *
   * Without it every subscriber to the same document opened its OWN Firestore listener and threw
   * it away on destroy, so a doc read by several components (or re-read on back-navigation)
   * rendered empty until a fresh snapshot arrived. Same 30 s grace window as searchData: the
   * listener and the last snapshot outlive the last unsubscribe, which is what makes a revisit
   * paint instantly on Safari / Firefox / iOS — those run on memoryLocalCache (see
   * @okr/shared-config firestore.ts), so there is no local copy and the refill is a full round
   * trip over forced long polling.
   *
   * catchError guards the open listener against an async PERMISSION_DENIED on sign-out / token
   * refresh (SCS-1E) which the callers' synchronous try/catch cannot see: unguarded it lands in
   * a consuming rxResource whose .value() re-throws inside change detection and crashes the app.
   * Emitting undefined reads as "no current user" to the downstream guards, which short-circuit
   * to empty lists — the correct sign-out behaviour. A denial while still signed in is
   * re-attached later and can heal the undefined; any other failure evicts the poisoned entry so
   * a later re-subscription builds a fresh listener (see settleFailedListener).
   *
   * @param path the full document path, `collection/key`
   * @param withOkey attach the Firestore document id as `okey` (models yes, plain objects no)
   */
  private sharedDoc<T>(path: string, withOkey: boolean): Observable<T | undefined> {
    const cacheKey = `${withOkey ? 'model' : 'object'}:${path}`;
    const cached = this.docCache.get(cacheKey) as Observable<T | undefined> | undefined;
    if (cached) return cached;

    const ref = doc(this.firestore, path);
    const shared$ = (withOkey
      ? (OFFLINE_DOC_COLLECTIONS.includes(path.split('/')[0]) ? this.savedDocData<T>(path) : docData(ref, { idField: 'okey' })) as Observable<T>
      : docData(ref) as Observable<T>
    ).pipe(
      // Survive a resume-time App Check expiry before treating the denial as final.
      this.recoverFromTokenDenial<T>(`sharedDoc(${path})`),
      this.settleFailedListener<T | undefined>(`sharedDoc(${path})`, undefined, () => {
        this.docCache.delete(cacheKey);
        firestoreSubscriptionMonitor.closed(cacheKey);
      }),
      // Messpunkt VOR share: echte Snapshots. Siehe FirestoreSubscriptionMonitor.
      tap(() => firestoreSubscriptionMonitor.sourceEmitted(cacheKey)),
      share({
        connector: () => new ReplaySubject<T | undefined>(1),
        resetOnRefCountZero: () => timer(30_000),
      })
    );

    // defer + tap NACH share: zählt Abonnements und ausgelieferte Werte (Replays eingeschlossen).
    const data$ = defer(() => {
      firestoreSubscriptionMonitor.subscribed(cacheKey);
      return shared$;
    }).pipe(tap(() => firestoreSubscriptionMonitor.deliveredValue(cacheKey)));

    this.docCache.set(cacheKey, data$);
    firestoreSubscriptionMonitor.opened('doc', path.split('/')[0], cacheKey);
    return data$;
  }

  /**
   * docData for a page or a section, with the copy saved on the device (spec 1.247) in place of a document the
   * Firestore cache does not hold (evicted, or the memory cache after a start). Only for an answer from the cache:
   * a document the server reports missing stays missing.
   */
  private savedDocData<T>(path: string): Observable<T | undefined> {
    return fromRef(doc(this.firestore, path), { includeMetadataChanges: true }).pipe(
      switchMap(snap => {
        if (snap.exists()) return of({ ...snap.data(), okey: snap.id } as T);
        if (!snap.metadata.fromCache) return of(undefined);
        return offlineDocs$.pipe(
          map(saved => saved.get(path)),
          distinctUntilChanged(),
          map(data => data ? { ...data, okey: snap.id } as T : undefined),
        );
      }),
    );
  }

  /**
   * Read ONE plain document that most signed-in users are NOT allowed to read (e.g. the protected
   * `courses/{key}/finance/settings`). A denial is the expected answer there, not a fault: it emits
   * `undefined`, logs at debug level, shows NO toast and never throws. The listener is not cached and
   * not re-attached (the slow re-attempts of {@link settleFailedListener} would be three wasted
   * round trips for a user who will never gain access); only the App Check recovery runs first, so a
   * resume-time token expiry is not mistaken for «no access».
   * @param path the full document path, `collection/key/sub/doc`
   * @returns the document data (no `okey`), or undefined when missing, denied or unreadable
   */
  public readObjectQuiet<T>(path: string): Observable<T | undefined> {
    if (!isBrowser(this.platformId) || !isFirestoreInitializedCheck() || !path) return of(undefined);
    try {
      return (docData(doc(this.firestore, path)) as Observable<T | undefined>).pipe(
        this.recoverFromTokenDenial<T | undefined>(`readObjectQuiet(${path})`),
        catchError((err: unknown) => {
          if ((err as { code?: string } | null)?.code === 'permission-denied') {
            console.debug(`FirestoreService.readObjectQuiet(${path}): not readable for this user.`);
          } else {
            console.error(`FirestoreService.readObjectQuiet(${path}) error:`, err);
          }
          return of(undefined);
        }),
      );
    } catch (err) {
      console.error(`FirestoreService.readObjectQuiet(${path}) error:`, err);
      return of(undefined);
    }
  }

  /**
   * Lookup a model in the Firestore database and return it as an Observable.
   * @param collectionName the name of the Firestore collection (this can be a path)
   * @param key the key of the document in the database
   * @return an Observable of the model, or undefined if the model could not be found or an error occurred
   */
  public readModel<T extends OkrModel>(collectionName: string, key: string | undefined): Observable<T | undefined> {
    // ensure that the method is only called in the browser context; return undefined in SSR context
    if (!isBrowser(this.platformId)) {
      return of(this.okrError(undefined, 'FirestoreService.readModel: This method can only be called in the browser context.', true));
    }
    if (collectionName?.length === 0) {
      return of(this.okrError(undefined, 'FirestoreService.readModel: collectionName is mandatory.', true));
    }
    if (!key) {
      return of(this.okrError(undefined, 'FirestoreService.readModel: key is mandatory.', true));
    }
    try {
      // we need to add the firestore document id as okey into the model
      return this.sharedDoc<T>(`${collectionName}/${key}`, true);
    }
    catch (ex) {
      console.error(`FirestoreService.readModel(${collectionName}/${key}) -> ERROR: `, ex);
      return of(this.okrError(this.toastController, `Could not read model ${collectionName}/${key} from the database.`));
    }
  }

  /**
   * Read ONE model by key with the same scope as a tenant list (`getSystemQuery`): a document
   * listener on `collectionName/key`, not a filtered collection query (spec 1.56).
   * Emits undefined for a missing key, a missing document, an archived document, or a document
   * that belongs neither to `tenantId` nor to the `'system'` sentinel — exactly what
   * `findByKey(list(), key)` returned before.
   * @param collectionName the name of the Firestore collection
   * @param key the key of the document; empty/undefined emits undefined without logging
   * @param tenantId the app tenant the document must belong to
   * @param includeArchived true keeps archived documents (the `getArchiveInclusiveQuery` scope)
   */
  public readTenantModel<T extends OkrModel>(collectionName: string, key: string | undefined | null, tenantId: string, includeArchived = false): Observable<T | undefined> {
    if (!key) return of(undefined);
    return this.readModel<T>(collectionName, key).pipe(
      map(model => model && (includeArchived || !model.isArchived) && (model.tenants ?? []).some(t => t === tenantId || t === SYSTEM_TENANT) ? model : undefined)
    );
  }

  /**
   * Lookup an object in the Firestore database and return it as an Observable.
   * @param collectionName the name of the Firestore collection (this can be a path)
   * @param key the key of the document in the database
   * @return an Observable of the object, or undefined if the object could not be found or an error occurred
   */
  public readObject<T>(collectionName: string, key: string | undefined): Observable<T | undefined> {
    // ensure that the method is only called in the browser context; return undefined in SSR context
    if (!isBrowser(this.platformId)) {
      return of(this.okrError(undefined, 'FirestoreService.readObject: This method can only be called in the browser context.', true));
    }
    if (collectionName?.length === 0) {
      return of(this.okrError(undefined, 'FirestoreService.readObject: collectionName is mandatory.', true));
    }
    if (!key) {
      return of(this.okrError(undefined, 'FirestoreService.readObject: key is mandatory.', true));
    }
    try {
      return this.sharedDoc<T>(`${collectionName}/${key}`, false);
    }
    catch (ex) {
      console.error(`FirestoreService.readObject(${collectionName}/${key}) -> ERROR: `, ex);
      return of(this.okrError(this.toastController, `Could not read object ${collectionName}/${key} from the database.`));
    }
  }

  /**
   * Update the OkrModel with id=uid with the given document.
   * Update is for non-destructive updates, ie. it updates the current value
   * within the database with the new value specified as the parameter.
   * @param collectionName the name of the Firestore collection to update the model in
   * @param model the changed OkrModel document to save
   * @param forceOverwrite whether to force overwrite the document if it exists; this can be used for createOrUpdate
   * @param suppressErrorToast when true, a failed write does NOT pop a user-facing toast; it is
   *        logged and reported to Sentry instead. Use for best-effort background writes (session
   *        heartbeat, telemetry) whose failure must never surface to the user.
   * @return a Promise of the key of the updated model or undefined if the operation failed
   */
  public async updateModel<T extends OkrModel>(
    collectionName: string, 
    model: T, 
    forceOverwrite = false,
    confirmMessage?: string,
    errorMessage?: string,
    currentUser?: UserModel,
    suppressErrorToast = false
  ): Promise<string | undefined> 
  {
    // ensure that the method is only called in the browser context; return undefined in SSR context
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.updateModel: This method can only be called in the browser context.', true);
    }
    if (collectionName?.length === 0) {
      return this.okrError(undefined, 'FirestoreService.updateModel: collectionName is mandatory.', true);
    }
    if (!model) {
      return this.okrError(undefined, 'FirestoreService.updateModel: model is mandatory.', true);
    }
    if (!model.tenants || model.tenants.length === 0) {
      return this.okrError(undefined, 'FirestoreService.updateModel: model.tenants is mandatory.', true);
    }
    const key = model.okey;
    if (!key || key.length === 0) {
      return this.okrError(undefined, 'FirestoreService.updateModel: model.okey is mandatory.', true);
    }

    // we delete attribute okey from the model because we don't want to store it in the database (_ref.id is available instead)
    const storedModel = removeKeyFromOkrModel(structuredClone(model));
    const updateModel = removeUndefinedFields(storedModel);
    try {
      // Same recovery as createModel: a tab woken from suspension holds a cached App Check token
      // the backend no longer accepts, and the pre-flight in `ensureAppCheckToken()` waves it
      // through. Both writes here are idempotent (fixed doc id, identical payload), so re-running
      // them after a forced attestation is safe. SCS-9W: a Safari tab that had been away for ~22 h
      // lost its session heartbeat this way.
      await this.writeWithTokenDenialRetry(`updateModel(${collectionName}/${key})`, () => {
        if (forceOverwrite) {
          debugData(`FirestoreService.updateModel: overwriting ${collectionName}/${key} (set).`, updateModel, currentUser);
          return setDoc(doc(this.firestore, `${collectionName}/${key}`), { ...updateModel });
        }
        debugData(`FirestoreService.updateModel: updating ${collectionName}/${key} (update).`, updateModel, currentUser);
        return updateDoc(doc(this.firestore, `${collectionName}/${key}`), { ...updateModel });
      });
      if (confirmMessage) {
        await this.okrShowToast(this.toastController, confirmMessage);
      }
      if (currentUser && this.autoCommentMute === 0) {
        debugMessage(`FirestoreService.updateModel(${collectionName}/${key}) -> OK`, currentUser);
        const comment = createComment(currentUser.okey, getFullName(currentUser.firstName, currentUser.lastName), this.i18n.comment_update_conf(), collectionName + '.' + key, this.env.tenantId);
        await this.saveComment(comment);
      }
      return Promise.resolve(key);
    }
    catch (ex) {
      console.error(`FirestoreService.updateModel(${collectionName}/${key}) -> ERROR: `, ex);
      if (suppressErrorToast) this.reportSilentWriteFailure(`updateModel(${collectionName}/${key})`, ex);
      const message = errorMessage ? errorMessage : `Could not update model ${collectionName}/${key} in the database.`;      
      return this.okrError(suppressErrorToast ? undefined : this.toastController, message);
    }
  }

  /**
   * Partial update: writes ONLY `fields` (updateDoc), never the rest of a cached model. For docs
   * whose other fields a Cloud Function may change concurrently, where re-sending a stale copy
   * would revert them (and a rule that whitelists the changed keys would deny the write).
   * Same App Check recovery and error toast as updateModel.
   * @param errorMessage an already RESOLVED message (never an i18n key)
   * @param confirmMessage an optional, already resolved confirmation shown as a toast after the write
   * @returns the key, or undefined if the write failed
   */
  public async updateFields(
    collectionName: string,
    key: string,
    fields: Record<string, unknown>,
    errorMessage?: string,
    confirmMessage?: string,
  ): Promise<string | undefined> {
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.updateFields: This method can only be called in the browser context.', true);
    }
    if (!collectionName || !key) {
      return this.okrError(undefined, 'FirestoreService.updateFields: collectionName and key are mandatory.', true);
    }
    try {
      await this.writeWithTokenDenialRetry(`updateFields(${collectionName}/${key})`, () =>
        updateDoc(doc(this.firestore, `${collectionName}/${key}`), { ...fields }));
      if (confirmMessage) await this.okrShowToast(this.toastController, confirmMessage);
      return key;
    }
    catch (ex) {
      console.error(`FirestoreService.updateFields(${collectionName}/${key}) -> ERROR: `, ex);
      return this.okrError(this.toastController, errorMessage ?? `Could not update ${collectionName}/${key} in the database.`);
    }
  }

  /**
   * Partial update computed from the STORED document: reads it in a transaction, lets `decide` derive
   * the fields from it, and writes them. Use it instead of {@link updateFields} whenever a field is
   * a list several people edit (e.g. `calevent.attendees`): a value computed from the client's copy
   * replaces everything written since that copy was loaded. That copy can be days old (a tab left
   * open, a stale cache) — on 2026-12-17 one sign-up reset an event's 31 answers to last week's 13.
   *
   * Unlike `updateDoc`, a transaction is not queued offline: it fails (error toast) instead of
   * being sent later over newer answers.
   *
   * @param decide gets the stored document (without `okey`) and returns the fields to write, or
   *        undefined to write nothing. Runs again when the transaction is retried: no side effects.
   * @param suppressErrorToast when true, a failed write shows no toast; it is logged and reported to
   *        Sentry instead, as in {@link updateModel}
   * @returns the fields written, `null` when `decide` wrote nothing or the document does not
   *        exist, undefined on error
   */
  public async updateFieldsFromStored<T>(
    collectionName: string,
    key: string,
    decide: (stored: T) => Record<string, unknown> | undefined,
    errorMessage?: string,
    suppressErrorToast = false,
  ): Promise<Record<string, unknown> | null | undefined> {
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.updateFieldsFromStored: This method can only be called in the browser context.', true);
    }
    if (!collectionName || !key) {
      return this.okrError(undefined, 'FirestoreService.updateFieldsFromStored: collectionName and key are mandatory.', true);
    }
    try {
      let written: Record<string, unknown> | null = null;
      await this.runTransactionWithRetry(`updateFieldsFromStored(${collectionName}/${key})`, async (transaction) => {
        written = null;   // a retried transaction starts over
        const ref = doc(this.firestore, `${collectionName}/${key}`);
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists()) return;
        const fields = decide(snapshot.data() as T);
        if (!fields) return;
        transaction.update(ref, { ...fields });
        written = fields;
      });
      return written;
    }
    catch (ex) {
      console.error(`FirestoreService.updateFieldsFromStored(${collectionName}/${key}) -> ERROR: `, ex);
      if (suppressErrorToast) this.reportSilentWriteFailure(`updateFieldsFromStored(${collectionName}/${key})`, ex);
      return this.okrError(suppressErrorToast ? undefined : this.toastController, errorMessage ?? `Could not update ${collectionName}/${key} in the database.`);
    }
  }

  /**
   * Partial update by FIELD PATH: writes ONLY the given `[path, value]` pairs in ONE `updateDoc`.
   * Where {@link updateFields} takes a map (a dotted key such as `attendance.p1` is split on the dot,
   * so a key that itself contains a dot would write a different field), this takes `FieldPath`
   * objects, whose segments are never re-split. Use it for one entry of a map field
   * (`new FieldPath('attendance', personKey)`), so neighbouring entries written by someone else at the
   * same time are not touched. Same App Check recovery and error toast as updateFields.
   * @param pairs at least one `[path, value]`; a string path is split on dots, as Firestore does
   * @param errorMessage an already RESOLVED message (never an i18n key)
   * @returns the key, or undefined if the write failed
   */
  public async updateFieldPaths(
    collectionName: string,
    key: string,
    pairs: ReadonlyArray<readonly [string | FieldPath, unknown]>,
    errorMessage?: string,
  ): Promise<string | undefined> {
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.updateFieldPaths: This method can only be called in the browser context.', true);
    }
    if (!collectionName || !key || pairs.length === 0) {
      return this.okrError(undefined, 'FirestoreService.updateFieldPaths: collectionName, key and at least one field are mandatory.', true);
    }
    try {
      const [first, ...rest] = pairs;
      const moreFieldsAndValues = rest.flatMap(([path, value]) => [path, value]);
      await this.writeWithTokenDenialRetry(`updateFieldPaths(${collectionName}/${key})`, () =>
        updateDoc(doc(this.firestore, `${collectionName}/${key}`), first[0], first[1], ...moreFieldsAndValues));
      return key;
    }
    catch (ex) {
      console.error(`FirestoreService.updateFieldPaths(${collectionName}/${key}) -> ERROR: `, ex);
      return this.okrError(this.toastController, errorMessage ?? `Could not update ${collectionName}/${key} in the database.`);
    }
  }

  /**
   * Update an object in the Firestore database.
   * Update is for non-destructive updates, ie. it updates the current value
   * within the database with the new value specified as the parameter.
   * @param collectionName the name of the Firestore collection to update the object in
   * @param key the document id of the object in the database
   * @param object the object with the new values
   * @param forceOverwrite whether to force overwrite the document if it exists; this can be used for createOrUpdate
   * @param confirmMessage an optional confirmation message to display in a toast after successful update
   * @returns a Promise of the key of the updated object of undefined if the operation failed
   */
   public async updateObject<T>(
    collectionName: string, 
    key: string, 
    object: T,
    forceOverwrite = false,
    confirmMessage?: string,
    currentUser?: UserModel
  ): Promise<string | undefined> 
  {
    // ensure that the method is only called in the browser context; return undefined in SSR context
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.updateObject: This method can only be called in the browser context.', true);
    }
    if (collectionName?.length === 0) {
      return this.okrError(undefined, 'FirestoreService.updateObject: collectionName is mandatory.', true);
    }
    if (key?.length === 0) {
      return this.okrError(undefined, 'FirestoreService.updateObject: object.key is mandatory.', true);
    }
    if (!object) {
      return this.okrError(undefined, 'FirestoreService.updateObject: object is mandatory.', true);
    }
    try {
      // spread operator ensures that the object is a pure JavaScript object (e.g. arrays)
      if (forceOverwrite) {
        debugData(`FirestoreService.updateObject: overwriting ${collectionName}/${key} (set).`, object, currentUser);
        await setDoc(doc(this.firestore, `${collectionName}/${key}`), { ...object});
      } else {
        debugData(`FirestoreService.updateObject: updating ${collectionName}/${key} (update).`, object, currentUser);
        await updateDoc(doc(this.firestore, `${collectionName}/${key}`), { ...object });  
      }
      if (confirmMessage) {
        await this.okrShowToast(this.toastController, confirmMessage);
      }
      return Promise.resolve(key);
    }
    catch (ex) {
      console.error(`FirestoreService.updateObject(${collectionName}/${key}) -> ERROR: `, ex);
      return this.okrError(this.toastController, `Could not update object ${collectionName}/${key}.`);
    }
  }

  /**
   * Save a comment to a Firestore document.
   * @param comment the comment model to save
   */
  public async saveComment(comment: CommentModel): Promise<void> {
    const commentRef = doc(collection(this.firestore, CommentCollection));
    await setDoc(commentRef, structuredClone(comment));
  }

  /**
   * Delete a model.
   * We don't delete models permanently. Instead we archive the models.
   * Admin can permanently delete archived models directly in the database.
   *
   * Tenant-aware: a document shared with other tenants (`tenants: ['scs', 'kring']`) is only
   * detached from the current tenant — archiving it would kill it in the other apps too.
   * `isArchived` is set only when the current tenant is the last one. See `getDeletePatch`.
   * @param collectionName the name of the Firestore collection to delete the model from
   * @param model the model document to delete
   * @return a promise of the key of the deleted model or undefined if the operation failed
   */
  public async deleteModel<T extends OkrModel>(
    collectionName: string, 
    model: T,
    confirmMessage?: string,
    errorMessage?: string,
    currentUser?: UserModel
  ): Promise<string | undefined> 
  {
    Object.assign(model, getDeletePatch(model.tenants, this.env.tenantId));
    const key = await this.updateModel(collectionName, model, false, confirmMessage, errorMessage, currentUser);
    if (key) auditDelete(collectionName); // spec 1.228 X1: batched, fire-and-forget
    return key;
  }

  /**
   * Delete an object in the database.
   * Objects are directly and permanently deleted in the database.
  * @param collectionName the name of the Firestore collection to delete the model from
  * @param key the document id of the object in the database
  * @param confirmMessage an optional toast text shown after the deletion
  * @param errorMessage an optional toast text shown when the deletion failed (default: a technical message)
  * @returns a Promise that resolves to the key of the deleted object or undefined if the operation failed
  */
  public async deleteObject(collectionName: string, key: string, confirmMessage?: string, errorMessage?: string): Promise<string | undefined> {
    // ensure that the method is only called in the browser context; return undefined in SSR context
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.deleteObject: This method can only be called in the browser context.', true);
    }
    if (collectionName?.length === 0) {
      return this.okrError(undefined, 'FirestoreService.deleteObject: collectionName is mandatory.', true);
    }
    if (key?.length === 0) {
      return this.okrError(undefined, 'FirestoreService.deleteObject: object.key is mandatory.', true);
    }
    try {
      await deleteDoc(doc(this.firestore, `${collectionName}/${key}`));
      auditDelete(collectionName); // spec 1.228 X1: batched, fire-and-forget
      if (confirmMessage) {
        await this.okrShowToast(this.toastController, confirmMessage);
      }
      return Promise.resolve(key);
    }
    catch (ex) {
      console.error(`FirestoreService.deleteObject(${collectionName}/${key}) -> ERROR: `, ex);
      return this.okrError(this.toastController, errorMessage ? errorMessage : `Could not delete object ${collectionName}/${key}.`);
    }
  }

  /**
   * Execute a Firestore query to search for data in a collection.
   * This method is stateless and can be called multiple times without side effects.
   * It returns an Observable that emits the results of the query.
   * It detects Safari browsers to handle known Safari-specific quirk with Firestore's WebSocket-base real-time listeners 
   * (e.g. onSnapshot or collectionData). Safari falls back to HTTP long polling via /channel endpoints, which can trigger 
   * stricter CORS checks or indexedDB access issues during page navigation/reloads, unlike Chrome's WebSocket preference.
   * @param collectionName The name of the collection.
   * @param dbQuery The query parameters.
   * @param orderByParam The field to order by. May be 'none' to indicate no ordering.
   * @param sortOrderParam The sort order (asc/desc).
   * @returns An Observable that emits the query results.
   */
  public searchData<T>(
    collectionName: string,
    dbQuery: DbQuery[],
    orderByParam = 'name',
    sortOrderParam = 'asc'
  ): Observable<T[]> {
    if (!isBrowser(this.platformId)) {
      return of([]);
    }

    if (!isFirestoreInitializedCheck()) {
      return of([]);
    }

    const cacheKey = JSON.stringify({ collectionName, dbQuery, orderByParam, sortOrderParam });

    // Return cached observable if exists (shared across all subscribers)
    if (this.queryCache.has(cacheKey)) {
      return this.queryCache.get(cacheKey)! as Observable<T[]>;
    }

    try {
      const queries = orderByParam === 'none' ? getQuery(dbQuery, 'none') : getQuery(dbQuery, orderByParam, sortOrderParam);
      const collectionRef = collection(this.firestore, collectionName);
      const queryRef = query(collectionRef, ...queries);

      // shareReplay to cache and share the latest emitted value among multiple subscribers.
      // catchError guards against ASYNC stream errors (e.g. a transient Firestore Listen
      // PERMISSION_DENIED during token refresh, SCS-13) which the outer try/catch — synchronous
      // only — cannot catch. Without it the error propagates into any consuming rxResource, whose
      // .value() then re-throws inside change detection and crashes the app. We log and fall back
      // to an empty list. A denial while signed in is re-attached later; anything else evicts the
      // poisoned cache entry so a later reload()/re-subscription rebuilds a fresh listener (see
      // settleFailedListener).
      const restart$ = new Subject<void>();
      const listener$ = defer(() => collectionData(queryRef, { idField: 'okey' }) as Observable<T[]>).pipe(
        // Survive a resume-time App Check expiry before treating the denial as final.
        this.recoverFromTokenDenial<T[]>(`searchData(${collectionName})`),
        this.settleFailedListener<T[]>(`searchData(${collectionName})`, [], () => {
          this.queryCache.delete(cacheKey);
          this.queryRestarts.delete(cacheKey);
          firestoreSubscriptionMonitor.closed(cacheKey);
          restart$.complete();   // lets the shared stream end together with the listener
        }),
      );
      // switchMap closes the old listener BEFORE it opens the new one. The order matters: while the
      // old one is open, the SDK attaches an equal query to it and replays its last snapshot.
      const shared$ = restart$.pipe(
        startWith(undefined),
        switchMap(() => listener$),
        // Keep the listener AND the last snapshot alive for 30 s after the last unsubscribe.
        // shareReplay({refCount: true}) tore both down the instant a list view was destroyed, so
        // navigating away and straight back re-opened the listener and rendered EMPTY until a
        // fresh snapshot arrived — the reported "an item is missing, then it reappears". Safari /
        // Firefox / iOS feel it worst: they run on memoryLocalCache (see @okr/shared-config
        // firestore.ts), so there is no local copy to paint from, and the refill is a full round
        // trip over forced long polling. The grace window makes back-navigation instant while
        // still releasing genuinely idle queries.
        // Messpunkt VOR share: echte Firestore-Snapshots. Siehe FirestoreSubscriptionMonitor.
        tap(() => firestoreSubscriptionMonitor.sourceEmitted(cacheKey)),
        share({
          connector: () => new ReplaySubject<T[]>(1),
          resetOnRefCountZero: () => timer(30_000),
        })
      );

      // defer + tap NACH share: zählt Abonnements und ausgelieferte Werte (Replays eingeschlossen).
      // Die drei Zähler zusammen unterscheiden «Firestore emittiert mehrfach» von «mehrere
      // Konsumenten bekommen denselben Wert erneut ausgespielt».
      const data$ = defer(() => {
        firestoreSubscriptionMonitor.subscribed(cacheKey);
        return shared$;
      }).pipe(tap(() => firestoreSubscriptionMonitor.deliveredValue(cacheKey)));

      this.queryCache.set(cacheKey, data$);
      this.queryRestarts.set(cacheKey, { collectionName, queryRef, restart$ });
      firestoreSubscriptionMonitor.opened('query', collectionName, cacheKey);
      return data$;
    } catch (err) {
      console.error('FirestoreService.searchData error:', err);
      return of([]);
    }
  }

  /**
   * Re-open every {@link searchData} listener of a collection that is in use, for a manual refresh or
   * after a long sleep. `resource.reload()` alone does not do this: it re-subscribes within the 30 s
   * grace and gets the same listener and its last snapshot back.
   *
   * Subscribers keep their current data until the new snapshot arrives. The server is asked first
   * (a count, outside the listen stream): browsers with the memory cache have no local copy, so
   * re-opening a listener without a connection would replace a good list with an empty one.
   *
   * A listener that has failed for good is no longer known here; `resource.reload()` rebuilds it, so
   * callers do both. Every refresh reads the documents again: never call it on each tab switch.
   *
   * @returns true if the listeners were re-opened, false if none is in use or the server did not answer
   */
  public async refreshCollection(collectionName: string): Promise<boolean> {
    const inUse = () => [...this.queryRestarts.values()].filter(q => q.collectionName === collectionName && q.restart$.observed);
    const probe = inUse()[0];
    if (!probe) return false;
    const reachable = await firstValueFrom(race(
      from(getCountFromServer(probe.queryRef)).pipe(map(() => true)),
      timer(FirestoreService.REFRESH_PROBE_MS).pipe(map(() => false)),
    ).pipe(catchError((err) => {
      console.debug(`FirestoreService.refreshCollection(${collectionName}): server not reachable, keeping the open listeners.`, err);
      return of(false);
    })));
    if (!reachable) return false;
    for (const { restart$ } of inUse()) restart$.next();
    return true;
  }

  /**
   * searchData with the snapshot's metadata, for the two badge sources (open tasks, open
   * invitations — 1.127 final review I2). searchData cannot tell «no items» from «listener failed»
   * (it settles a failure on []) or from «offline cold start, empty cache»; the badge must, because
   * writing such a 0 to the server ledger lowers the member's badge on every other device.
   * `fromCache` comes from snapshot metadata (listened with includeMetadataChanges, so the switch
   * from the cache replay to the server result is emitted even when the documents are equal);
   * `failed` is true on the fallback after an error. Same token-denial recovery, settle and
   * 30 s cache grace as searchData; other searchData callers are not affected.
   */
  public searchDataWithMeta<T>(
    collectionName: string,
    dbQuery: DbQuery[],
    orderByParam = 'name',
    sortOrderParam = 'asc'
  ): Observable<{ items: T[] } & BadgeSourceMeta> {
    type Result = { items: T[] } & BadgeSourceMeta;
    const failed: Result = { items: [], fromCache: false, failed: true };
    if (!isBrowser(this.platformId) || !isFirestoreInitializedCheck()) return of(failed);

    const cacheKey = JSON.stringify({ meta: true, collectionName, dbQuery, orderByParam, sortOrderParam });
    if (this.queryCache.has(cacheKey)) {
      return this.queryCache.get(cacheKey)! as Observable<Result>;
    }
    try {
      const queries = orderByParam === 'none' ? getQuery(dbQuery, 'none') : getQuery(dbQuery, orderByParam, sortOrderParam);
      const queryRef = query(collection(this.firestore, collectionName), ...queries);
      const shared$ = fromRef(queryRef, { includeMetadataChanges: true }).pipe(
        map((snap): Result => ({
          items: snap.docs.map(d => ({ ...d.data(), okey: d.id }) as T),
          fromCache: snap.metadata.fromCache,
          failed: false,
        })),
        this.recoverFromTokenDenial<Result>(`searchDataWithMeta(${collectionName})`),
        this.settleFailedListener<Result>(`searchDataWithMeta(${collectionName})`, failed, () => {
          this.queryCache.delete(cacheKey);
        }),
        share({
          connector: () => new ReplaySubject<Result>(1),
          resetOnRefCountZero: () => timer(30_000),
        })
      );
      this.queryCache.set(cacheKey, shared$);
      return shared$;
    } catch (err) {
      console.error('FirestoreService.searchDataWithMeta error:', err);
      return of(failed);
    }
  }

  /**
   * One-shot, consistent read of a collection — the Promise-returning counterpart to {@link searchData}.
   *
   * Use this for "load once, then process" reads (building an index, an export, a migration step):
   * anywhere you would otherwise write `firstValueFrom(searchData(...))` or `searchData(...).pipe(take(1))`.
   *
   * Why it exists: searchData returns a real-time onSnapshot stream whose FIRST emission can be an
   * empty/partial snapshot served from the local cache (metadata.fromCache) before the server snapshot
   * arrives — always so on Safari/Firefox, which use memoryLocalCache and are cold on every reload.
   * Taking that first emission (firstValueFrom/take(1)/first()) intermittently yields incomplete data.
   * getDocs returns a single consistent snapshot (server when online) and never hands back a cache-first
   * partial. Same query construction as searchData, so filters/ordering are identical.
   */
  public async getDataOnce<T>(
    collectionName: string,
    dbQuery: DbQuery[],
    orderByParam = 'name',
    sortOrderParam = 'asc'
  ): Promise<T[]> {
    if (!isBrowser(this.platformId)) return [];
    if (!isFirestoreInitializedCheck()) return [];

    try {
      const queries = orderByParam === 'none' ? getQuery(dbQuery, 'none') : getQuery(dbQuery, orderByParam, sortOrderParam);
      const collectionRef = collection(this.firestore, collectionName);
      const queryRef = query(collectionRef, ...queries);
      const snapshot = await getDocs(queryRef);
      return snapshot.docs.map(d => ({ ...d.data(), okey: d.id })) as T[];
    } catch (err) {
      console.error('FirestoreService.getDataOnce error:', err);
      return [];
    }
  }

  /**
   * Server-side count of a query (aggregation, one billed read per 1000 docs) — for dashboard
   * figures that need a number, not the documents. Returns undefined when it cannot be read
   * (offline: aggregations never come from the cache), so the caller can show «—».
   */
  public async countOnce(collectionName: string, dbQuery: DbQuery[]): Promise<number | undefined> {
    if (!isBrowser(this.platformId) || !isFirestoreInitializedCheck()) return undefined;
    try {
      const queryRef = query(collection(this.firestore, collectionName), ...getQuery(dbQuery, 'none'));
      const snapshot = await getCountFromServer(queryRef);
      return snapshot.data().count;
    } catch (err) {
      console.warn('FirestoreService.countOnce failed:', err);
      return undefined;
    }
  }

  /**
   * One consistent read of a single document — the counterpart of getDataOnce for readModel. Use it
   * wherever the caller takes ONE value (`firstValueFrom(readModel(...))` is the trap): readModel's
   * docData emits the local cache first, and on Chromium that is the persistent IndexedDB cache, so a
   * document changed by a Cloud Function or the console can come back in its old state indefinitely.
   * getDoc reads from the server when online (cache only offline). Returns undefined when absent or
   * unreadable.
   */
  public async readModelOnce<T extends OkrModel>(collectionName: string, key: string): Promise<T | undefined> {
    if (!isBrowser(this.platformId) || !isFirestoreInitializedCheck() || !collectionName || !key) return undefined;
    try {
      const snapshot = await getDoc(doc(this.firestore, `${collectionName}/${key}`));
      return snapshot.exists() ? ({ ...snapshot.data(), okey: snapshot.id } as T) : undefined;
    } catch (err) {
      console.error(`FirestoreService.readModelOnce(${collectionName}/${key}) error:`, err);
      return undefined;
    }
  }

  /**
   * One strict SERVER read of a single document by path (`collection/key/sub/doc`), for a caller that WRITES the
   * result back: it must tell «does not exist» from «could not be read».
   * - `null`      the server answered and the document does not exist,
   * - the data    the document (no `okey`),
   * - rejects     anything else: offline, denied, App Check, timeout. Never answers from the local cache
   *               (an uncached document looks identical to a missing one there), and never shows a toast.
   * `readObjectQuiet` is the opposite on purpose (a denial is its normal answer) and unfit for this.
   */
  public async readObjectStrict<T>(path: string): Promise<T | null> {
    if (!isBrowser(this.platformId) || !isFirestoreInitializedCheck() || !path) {
      throw new Error(`FirestoreService.readObjectStrict(${path}): Firestore is not available.`);
    }
    const snapshot = await getDocFromServer(doc(this.firestore, path));
    return snapshot.exists() ? (snapshot.data() as T) : null;
  }

  /**
   * Like getDataOnce, but a failed read REJECTS instead of looking like an empty result. For callers
   * that act on the result (e.g. detaching every child of a record before deleting it), where
   * "0 documents" and "could not read" must not be confused. Single getDocs snapshot, server when online. Optional ordering (default none) as in getDataOnce.
   */
  public async getDataOnceStrict<T>(collectionName: string, dbQuery: DbQuery[], orderByParam = 'none', sortOrderParam = 'asc'): Promise<T[]> {
    if (!isBrowser(this.platformId) || !isFirestoreInitializedCheck()) {
      throw new Error(`FirestoreService.getDataOnceStrict(${collectionName}): Firestore is not available.`);
    }
    const queries = orderByParam === 'none' ? getQuery(dbQuery, 'none') : getQuery(dbQuery, orderByParam, sortOrderParam);
    const queryRef = query(collection(this.firestore, collectionName), ...queries);
    const snapshot = await getDocs(queryRef);
    return snapshot.docs.map(d => ({ ...d.data(), okey: d.id })) as T[];
  }

  /**
   * Like getDataOnceStrict, but always from the SERVER (never the local cache), so a write made elsewhere a moment ago
   * is seen. For checks that guard a write (e.g. a per-meeting cap). Rejects when the server cannot be reached.
   * Optional ordering (default none) as in getDataOnce.
   */
  public async getDataFromServerStrict<T>(collectionName: string, dbQuery: DbQuery[], orderByParam = 'none', sortOrderParam = 'asc'): Promise<T[]> {
    if (!isBrowser(this.platformId) || !isFirestoreInitializedCheck()) {
      throw new Error(`FirestoreService.getDataFromServerStrict(${collectionName}): Firestore is not available.`);
    }
    const queries = orderByParam === 'none' ? getQuery(dbQuery, 'none') : getQuery(dbQuery, orderByParam, sortOrderParam);
    const snapshot = await getDocsFromServer(query(collection(this.firestore, collectionName), ...queries));
    return snapshot.docs.map(d => ({ ...d.data(), okey: d.id })) as T[];
  }

  /**
   * Like updateObject (merge, no overwrite), but silent and strict: no toast, and a failed write
   * REJECTS instead of returning undefined. For bulk bookkeeping where the caller reports one summary.
   * A denial from a stale App Check token is retried once (`writeWithTokenDenialRetry`); the final
   * failure still rejects.
   */
  public async updateObjectStrict(collectionName: string, key: string, object: Record<string, unknown>): Promise<void> {
    if (!collectionName || !key) throw new Error('FirestoreService.updateObjectStrict: collectionName and key are mandatory.');
    await this.writeWithTokenDenialRetry(`updateObjectStrict(${collectionName}/${key})`, () =>
      updateDoc(doc(this.firestore, `${collectionName}/${key}`), { ...object }));
  }

  public listAllObjects<T>(collectionName: string, addOkey = false): Observable<T[]> {
    const collectionRef = collection(this.firestore, collectionName);
    const queryRef = query(collectionRef);
    const data$ = addOkey ? collectionData(queryRef, { idField: 'okey' }) as Observable<T[]> : collectionData(queryRef) as Observable<T[]>;
    // see readModel: guards the open listener against an async PERMISSION_DENIED on sign-out /
    // token refresh, which would otherwise re-throw inside change detection via a consuming resource.
    return data$.pipe(
      catchError((err) => {
        this.reportStreamError(`listAllObjects(${collectionName})`, err);
        return of<T[]>([]);
      })
    );
  }

  // Optional: Clear cache for a specific query
  public clearCache(collectionName: string, dbQuery: DbQuery[], orderByParam = 'name', sortOrderParam = 'asc') {
    const cacheKey = JSON.stringify({ collectionName, dbQuery, orderByParam, sortOrderParam });
    this.queryCache.delete(cacheKey);
    this.queryRestarts.delete(cacheKey);
  }

  /**
   * Copy-on-write split of a document shared by several tenants.
   *
   * When the current tenant edits a document whose `tenants[]` also lists other tenants, the
   * shared document must NOT be mutated. Instead, atomically:
   *   a) create a NEW document with the edits and `tenants: [currentTenant]`, and
   *   b) remove the current tenant from the source document's `tenants[]` — only when it is
   *      listed there. A tenant that reads the source through the `system` sentinel is not, the
   *      rules refuse that write, and it would fail the whole batch; `pickForTenant` already lets
   *      the copy win over the shared original.
   * Both halves in one batch — a partial apply would leave the tenant in two definitions or in
   * none, and nothing in the app would report it (see the `tag-model` skill).
   *
   * THE FORK'S ID. A random id is right where the fork is found by IDENTITY — `categories` by
   * `name`, `tags` by `tagModel`, both resolved through `pickForTenant`. It is WRONG wherever
   * the document is found by its id: a CMS page is addressed by the id embedded in a menu url
   * (`/public/impressum/c-contentpage`) and a section by the id its page lists, so a randomly
   * named fork would never be read again — the tenant would keep seeing the shared original and
   * its edit would look silently lost. Those callers pass `newKey` and use the
   * `<sourceOkey>_<tenantId>` convention `PageService.read` / `SectionService.read` already
   * prefer over the shared original.
   *
   * @param collectionName the collection holding the shared document
   * @param source the shared document as read (okey set)
   * @param changes the current tenant's edits, merged onto the source
   * @param errorMessage toast shown when the batch fails
   * @param newKey the fork's document id; defaults to a random one
   * @return the key of the new tenant-specific document, or undefined on failure
   */
  public async forkModel<T extends OkrModel>(
    collectionName: string,
    source: T,
    changes: Partial<T>,
    errorMessage?: string,
    newKey?: string,
  ): Promise<string | undefined> {
    if (!isBrowser(this.platformId)) {
      return this.okrError(undefined, 'FirestoreService.forkModel: This method can only be called in the browser context.', true);
    }
    if (!source?.okey) {
      return this.okrError(undefined, 'FirestoreService.forkModel: source.okey is mandatory.', true);
    }
    const tenantId = this.env.tenantId;
    const forkKey = newKey ?? generateRandomString(20);
    const forked = removeUndefinedFields(removeKeyFromOkrModel(structuredClone({ ...source, ...changes })));
    forked.tenants = [tenantId];

    try {
      const batch = this.getBatch();
      batch.set(doc(this.firestore, `${collectionName}/${forkKey}`), forked);
      if (canWriteTenant(source, tenantId)) {
        batch.update(doc(this.firestore, `${collectionName}/${source.okey}`), { tenants: arrayRemove(tenantId) });
      }
      await batch.commit();
      return forkKey;
    }
    catch (ex) {
      console.error(`FirestoreService.forkModel(${collectionName}/${source.okey}) -> ERROR:`, ex);
      return this.okrError(this.toastController, errorMessage ?? `Could not fork model ${collectionName}/${source.okey}.`);
    }
  }

  /**
   * Commits a batch with the same recovery as `createModel`: a denied commit re-attests App Check
   * and is retried once. Use it for every multi-document write outside this service, because
   * iOS/iPadOS wakes a backgrounded app with an expired token.
   *
   * A WriteBatch can only be committed once, so the retry needs a new one: `build` runs again and
   * must therefore do nothing but add writes to the batch it is given.
   */
  public async commitBatch(context: string, build: (batch: WriteBatch) => void | Promise<void>): Promise<void> {
    await this.writeWithTokenDenialRetry(context, async () => {
      const batch = this.getBatch();
      await build(batch);
      await batch.commit();
    });
  }

  /**
   * Waits until every write queued in this client has been answered by the server. Call it before a Cloud
   * Function that reads a document the user may just have saved: lists show a local write at once, while the
   * server can be far behind on a slow or stalled connection (KRING-1P: 36 s).
   *
   * @returns false when the writes are still pending after `timeoutMs` (e.g. offline). Never rejects.
   */
  public async waitForWrites(timeoutMs = 10_000): Promise<boolean> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => { timeoutId = setTimeout(() => resolve(false), timeoutMs); });
    try {
      return await Promise.race([waitForPendingWrites(this.firestore).then(() => true), timedOut]);
    } catch (ex) {
      console.warn('FirestoreService.waitForWrites: ', ex);
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /** Runs a transaction with the App Check recovery of {@link commitBatch}. */
  public async runTransactionWithRetry(context: string, update: (transaction: Transaction) => Promise<void>): Promise<void> {
    await this.writeWithTokenDenialRetry(context, () => runTransaction(this.firestore, update));
  }

  /**
   * Read, decide and write in ONE transaction. Unlike `updateDoc` and a batch, a transaction is never queued while
   * offline (a queued write is sent much later, over newer work): it fails, and a document that changes between
   * the read and the write is read and decided again. What is written equals `createModel` / `updateModel` / `forkModel`, with the same
   * toasts, history comment and App Check retry; only a failed or slow comment or toast does not delay or fail the save.
   *
   * When it is unclear whether a commit was applied (its answer was lost), the document is read once more: if it holds
   * what was sent, the write counts as `written`. Never rejects.
   *
   * @param decide reads what it needs through `read` (a server read without `okey`; null = does not exist) and says what to write. Runs
   *        again when the transaction is retried: no side effects.
   * @param isSame whether the stored document holds what was sent
   */
  public async writeChecked<T extends OkrModel, R>(
    collectionName: string,
    decide: (read: (key: string) => Promise<T | null>) => Promise<CheckedDecision<T, R>>,
    isSame: (sent: T, stored: T) => boolean,
    messages: CheckedWriteMessages,
    currentUser?: UserModel,
  ): Promise<CheckedWriteResult<T, R>> {
    if (!isBrowser(this.platformId)) {
      this.okrError(undefined, 'FirestoreService.writeChecked: This method can only be called in the browser context.', true);
      return { status: 'failed' };
    }
    const run: { write?: CheckedWrite<T>; sent?: { write: CheckedWrite<T>; data: T }; sends: number; readError?: unknown } = { sends: 0 };
    try {
      await this.writeWithTokenDenialRetry(`writeChecked(${collectionName})`, () => this.runSignedInTransaction(async (transaction) => {
        const known = new Map<string, T | null>();
        const read = async (key: string): Promise<T | null> => {
          const stored = known.get(key);
          if (stored !== undefined) return stored;
          try {
            const snapshot = await transaction.get(doc(this.firestore, `${collectionName}/${key}`));
            const data = snapshot.exists() ? (snapshot.data() as unknown as T) : null;
            known.set(key, data);
            return data;
          } catch (ex) {
            const error = ((ex as { code?: string } | null)?.code ?? '').startsWith('auth/') ? signInError(ex) : ex;
            run.readError = error;
            throw error;
          }
        };

        const decision = await decide(read);
        if (decision.kind === 'refuse') throw new CheckedWriteRefusal(decision.reason);
        if (decision.kind === 'fail') throw new Error(decision.message);
        run.write = decision;
        const path = `${collectionName}/${decision.key}`;
        const data = this.checkedData(decision);
        if (decision.kind === 'create' && await read(decision.key) !== null) throw new DocumentExistsError(path);
        // the rule of forkModel; read before anything is written, as a transaction demands
        const detaches = decision.kind === 'fork' && canWriteTenant(await read(decision.original), this.env.tenantId);

        if (decision.kind === 'update') {
          transaction.update(doc(this.firestore, path), { ...data } as Record<string, unknown>);
        } else {
          transaction.set(doc(this.firestore, path), { ...data });
        }
        if (decision.kind === 'fork' && detaches) {
          transaction.update(doc(this.firestore, `${collectionName}/${decision.original}`), { tenants: arrayRemove(this.env.tenantId) });
        }
        run.sent = { write: decision, data };
        run.sends++;
      }));
    } catch (ex) {
      return this.failedCheckedWrite<T, R>(collectionName, ex, run, isSame, messages, currentUser);
    }
    // the transaction cannot succeed without having sent
    return run.sent ? this.checkedWritten(collectionName, run.sent, messages, currentUser) : { status: 'failed' };
  }

  /**
   * A transaction that fails when there is no usable sign-in, instead of never settling. The SDK's transaction hangs forever with an ID
   * token that has expired and cannot be refreshed (a device that wakes up before its network, or was offline for long), so the
   * token is fetched first: a cached one costs nothing. Nobody signed in is no failure here: the rules decide.
   */
  private async runSignedInTransaction(update: (transaction: Transaction) => Promise<void>): Promise<void> {
    try {
      await this.auth.currentUser?.getIdToken();
    } catch (ex) {
      throw signInError(ex);
    }
    await runTransaction(this.firestore, update);
  }

  /** What is stored for a checked write: as in `createModel`, `updateModel` and `forkModel`. */
  private checkedData<T extends OkrModel>(write: CheckedWrite<T>): T {
    const data = removeUndefinedFields(removeKeyFromOkrModel(structuredClone(write.model))) as unknown as T;
    if (write.kind !== 'update') data.tenants = [this.env.tenantId];
    if (!data.tenants || data.tenants.length === 0) throw new Error('FirestoreService.writeChecked: model.tenants is mandatory.');
    return data;
  }

  private checkedWritten<T extends OkrModel>(
    collectionName: string, sent: { write: CheckedWrite<T>; data: T }, messages: CheckedWriteMessages, currentUser?: UserModel,
  ): Extract<CheckedWriteResult<T, never>, { status: 'written' }> {
    const { kind, key } = sent.write;
    this.noteCheckedWrite(collectionName, kind, key, messages, currentUser);
    return { status: 'written', key, sent: sent.data, kind };
  }

  /** Toast and history comment of a checked write. Neither is waited for nor can fail the save: the document is written already. */
  private noteCheckedWrite(
    collectionName: string, kind: CheckedWrite<OkrModel>['kind'], key: string, messages: CheckedWriteMessages, currentUser?: UserModel,
  ): void {
    if (kind === 'fork') return;    // as forkModel: neither
    const [confirm, text] = kind === 'create'
      ? [messages.createConfirm, this.i18n.comment_initial_conf] : [messages.updateConfirm, this.i18n.comment_update_conf];
    const report = (ex: unknown) => console.error(`FirestoreService.writeChecked(${collectionName}/${key}): written, but the toast or the comment failed:`, ex);
    if (confirm) this.okrShowToast(this.toastController, confirm).catch(report);
    if (!currentUser || this.autoCommentMute > 0) return;
    try {
      const comment = createComment(currentUser.okey, getFullName(currentUser.firstName, currentUser.lastName), text(), `${collectionName}.${key}`, this.env.tenantId);
      this.saveComment(comment).catch(report);
    } catch (ex) {
      report(ex);
    }
  }

  private async failedCheckedWrite<T extends OkrModel, R>(
    collectionName: string,
    ex: unknown,
    run: { write?: CheckedWrite<T>; sent?: { write: CheckedWrite<T>; data: T }; sends: number; readError?: unknown },
    isSame: (sent: T, stored: T) => boolean,
    messages: CheckedWriteMessages,
    currentUser?: UserModel,
  ): Promise<CheckedWriteResult<T, R>> {
    const code = (ex as { code?: string } | null)?.code ?? '';
    const signIn = ex instanceof SignInError ? ex : undefined;
    const atRead = !!signIn || (run.readError !== undefined && ex === run.readError);
    const refusal = ex instanceof CheckedWriteRefusal ? ex : undefined;
    const sent = run.sent;

    // unclear: an answer was lost. A retry then finds our own document, or cannot read at all any more.
    const unclear = !!sent && (run.sends > 1 || atRead || !NOT_APPLIED.includes(code));
    let readable = true;
    if (sent && unclear) {
      try {
        const stored = await this.readObjectStrict<T>(`${collectionName}/${sent.write.key}`);
        if (stored && isSame(sent.data, stored)) return this.checkedWritten(collectionName, sent, messages, currentUser);
      } catch (readEx) {
        readable = false;
        console.warn(`FirestoreService.writeChecked(${collectionName}/${sent.write.key}): it is not known whether it was written:`, readEx);
      }
    }
    if (refusal) return { status: 'refused', reason: refusal.reason as R };
    const maybe = sent && unclear ? { sent: sent.data } : {};
    if ((atRead && !signIn?.ended) || (!readable && !NOT_APPLIED.includes(code))) {
      console.warn(`FirestoreService.writeChecked(${collectionName}): the server cannot be read:`, ex);
      return { status: 'offline', ...maybe };
    }

    const key = run.write?.key ?? '';
    console.error(`FirestoreService.writeChecked(${collectionName}/${key}) -> ERROR:`, ex);
    if (ex instanceof DocumentExistsError) {
      captureMessage(`FirestoreService.writeChecked refused to overwrite ${ex.path}`, {
        level: 'warning', tags: { firestoreCode: 'already-exists', collection: collectionName }, extra: { path: ex.path },
      });
    }
    this.okrShowToast(this.toastController, run.write?.kind === 'create' ? messages.createError : messages.updateError)
      .catch((toastEx) => console.error('FirestoreService.writeChecked: the toast failed:', toastEx));
    return { status: 'failed', ...maybe };
  }

  /**
   * Execute multiple write operations as a single batch (set, update, delete).
   * Use like this:
   * a) const batch = firestoreService.getBatch();
   * b) batch.set(...); batch.update(...); batch.delete(...);
   * c) await batch.commit();
   * @returns 
   */
  public getBatch(): WriteBatch {
    return writeBatch(this.firestore);
  }

  /**
   * Check that a given person is a current user of the application in THIS tenant.
   * This is important to avoid opening direct chats to non-users.
   *
   * Reads the person's `accountTenants` mirror, NOT the `users` collection: the users
   * rule is `own doc ∨ privileged`, so a plain member's query was denied and the swallowed
   * error made every person look like a non-user (no chat action ever offered). The mirror
   * is written by the account-mirror Cloud Function and lives on the tenant-readable person
   * document. `?? []` because persons written before the field existed read back undefined.
   */
  public async isPersonUser(personKey: string): Promise<boolean> {
    try {
      const snapshot = await getDoc(doc(this.firestore, `${PersonCollection}/${personKey}`));
      const person = snapshot.data() as PersonModel | undefined;
      return (person?.accountTenants ?? []).includes(this.env.tenantId);
    }
    catch (ex) {
      console.error(`FirestoreService.isPersonUser(${personKey}) -> ERROR: `, ex);
      return false;
    }
  }
}
