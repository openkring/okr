/**
 * A time limit for the account check Firebase Auth runs while it restores a stored login (KRING-15).
 *
 * Before onAuthStateChanged emits, the SDK ALWAYS calls `accounts:lookup` for a stored user
 * (`reloadAndSetCurrentUserOrClear` in @firebase/auth), also when the ID token is still valid. Its
 * own limit is 30 s (60 s in a Cordova shell), while the restore watchdog shows the "try again"
 * panel after 10 s. A user on a weak network therefore reloaded into the same wait, again and again.
 *
 * Aborting the call is safe: the SDK reports it as `auth/network-request-failed`, the one error
 * after which it keeps the stored user signed in. The token is valid at that point, because the SDK
 * renews an expired one (securetoken.googleapis.com, not touched here) before it calls the lookup.
 * A disabled or deleted account is then noticed at the next token renewal, exactly as after the
 * SDK's own timeout; the security rules decide on every read either way.
 */

/** Clearly below the restore watchdog (READINESS_TIMEOUT_MS, 10 s), so the app opens before its panel shows. */
export const STARTUP_LOOKUP_LIMIT_MS = 5_000;

const LOOKUP_PATH = '/accounts:lookup';

/** The part of the global object this module replaces; tests pass a plain object. */
export interface FetchHost {
  fetch: typeof fetch;
}

let lookupAborted = false;

/** Whether this boot gave up on the account check and went on with the stored login (for the startup marks). */
export function wasStartupLookupAborted(): boolean {
  return lookupAborted;
}

/**
 * Limit every `accounts:lookup` request until the returned function is called. The SDK offers no
 * hook for its requests, so this wraps the global `fetch`; all other requests pass through untouched.
 *
 * Install it right before `initializeAuth` and release it as soon as Auth is ready: later lookups
 * (a sign-in, a profile reload) must keep the SDK's own limit, there a failure is shown to the user.
 *
 * The limit runs until the release, not until the response headers: the SDK reads the body outside
 * its own timeout, so a body that never arrives would hang without any limit.
 */
export function limitStartupLookup(host: FetchHost = globalThis, limitMs = STARTUP_LOOKUP_LIMIT_MS): () => void {
  lookupAborted = false;
  if (typeof host.fetch !== 'function') return () => undefined;

  const original = host.fetch;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let active = true;

  const limited: typeof fetch = (input, init) => {
    if (!active || !isLookup(input)) return original.call(host, input, init);
    const controller = new AbortController();
    timers.add(setTimeout(() => {
      lookupAborted = true;
      controller.abort();
    }, limitMs));
    return original.call(host, input, { ...init, signal: controller.signal });
  };
  host.fetch = limited;

  return () => {
    active = false;
    timers.forEach(clearTimeout);
    timers.clear();
    // Somebody may have wrapped fetch after us; then our wrapper stays in the chain and only passes through.
    if (host.fetch === limited) host.fetch = original;
  };
}

function isLookup(input: RequestInfo | URL): boolean {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return url.includes(LOOKUP_PATH);
}
