/**
 * The wake watchdog's "is the app stuck?" decision, as a pure function.
 *
 * The health probe used to collapse every failed server read into "stuck", so a read the backend
 * actively refused looked the same as a frozen stack. A refusal is the opposite of a hang: the
 * network, App Check client, auth and the Firestore stream all answered — and a reload cannot turn
 * a "no" into a "yes". SCS-CS: an Android emulator that fails Play Integrity had every read denied
 * and was reloaded on every wake (69 times), without ever healing.
 */

/**
 * Firestore codes that do NOT prove the backend answered: the client gave up (offline, backoff,
 * deadline) or was torn down. Everything else is a reply from the server.
 */
const NO_ANSWER_CODES = new Set(['unavailable', 'deadline-exceeded', 'cancelled', 'unknown']);

/** Outcome of one bounded health read: it resolved, timed out, or rejected with this error. */
export type HealthProbeOutcome =
  | { kind: 'ok' }
  | { kind: 'timeout' }
  | { kind: 'error'; error: unknown };

/** True when the app looks stuck and a recovery step (network reset, then reload) is warranted. */
export function isStuck(outcome: HealthProbeOutcome): boolean {
  if (outcome.kind === 'ok') return false;
  if (outcome.kind === 'timeout') return true;
  const code = (outcome.error as { code?: unknown } | null)?.code;
  return typeof code !== 'string' || NO_ANSWER_CODES.has(code);
}

/**
 * True when a health check ran longer on the wall clock than its own timeouts allow. Timers stand
 * still while the device sleeps, so the device dropped back to sleep during the check and its
 * timeouts say nothing about the app. SCS-CS: a Mac in Power Nap woke for seconds at a time; a
 * check of at most 40 s took 14 minutes and ended in a reload that nothing had justified.
 */
export function sleptDuringCheck(startedAt: number, now: number, budgetMs: number): boolean {
  return now - startedAt > budgetMs;
}

/** What to do once a wake check found the app stuck. */
export type StuckAction = 'skip' | 'offer-overlay' | 'offer-guard' | 'reload';

/**
 * Decide how a stuck verdict ends.
 *
 * A reload heals a stack that froze while the device slept — so it only makes sense when the
 * stack worked before. SC7-4: on a phone whose browser never completed App Check, Firestore had
 * not reached the server once since the page loaded; the first wake found it "stuck" and reloaded
 * the login page while the user was signing in. That reload is a repeat of the cold start that had
 * already failed, so a page that was never healthy is left alone.
 *
 * Otherwise: with an overlay open (possible unsaved input) or a reload moments ago (a reload that
 * did not heal must not loop), offer the reload instead of doing it.
 */
export function stuckAction(state: { everHealthy: boolean; overlayOpen: boolean; reloadedRecently: boolean }): StuckAction {
  if (!state.everHealthy) return 'skip';
  if (state.overlayOpen) return 'offer-overlay';
  if (state.reloadedRecently) return 'offer-guard';
  return 'reload';
}
