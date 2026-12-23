import { Capacitor } from '@capacitor/core';
import { CustomProvider, ReCaptchaEnterpriseProvider } from 'firebase/app-check';

/**
 * Which App Check provider the JS SDK gets (spec 1.10 §6.3).
 *
 * Web: reCAPTCHA Enterprise, as before. Native (Capacitor): the WebView runs at https://localhost,
 * which is not on the shared reCAPTCHA key's allowlist, and reCAPTCHA scores inside WebViews are
 * unreliable. So native apps attest with Play Integrity / App Attest through
 * @capacitor-firebase/app-check, and the JS SDK receives that token via a CustomProvider.
 * registerAppCheck() and the recovery logic in app-check.ts are unaffected: they only see the JS
 * AppCheck instance.
 */
export interface AppCheckProviderOptions {
  production: boolean;
  recaptchaEnterpriseKey: string;
  /** environment.services.appcheckDebugToken — the fixed WEB debug token. */
  debugToken?: string;
}

export interface AppCheckProviderChoice {
  platform: 'web' | 'native';
  provider: ReCaptchaEnterpriseProvider | CustomProvider;
  /**
   * Value for window.FIREBASE_APPCHECK_DEBUG_TOKEN, or undefined to leave it unset. Always
   * undefined on native: a JS debug token makes the SDK bypass the provider, so the native
   * attestation would silently never run.
   */
  webDebugToken?: string | true;
}

/** Used when the native SDK reports no expiry. The JS SDK needs one to schedule its refresh. */
const FALLBACK_TOKEN_LIFETIME_MS = 30 * 60_000;

export function chooseAppCheckProvider(options: AppCheckProviderOptions): AppCheckProviderChoice {
  if (Capacitor.isNativePlatform()) {
    return {
      platform: 'native',
      provider: new CustomProvider({ getToken: createNativeTokenSource(!options.production) }),
    };
  }
  return {
    platform: 'web',
    provider: new ReCaptchaEnterpriseProvider(options.recaptchaEnterpriseKey),
    webDebugToken: options.production ? undefined : (options.debugToken || true),
  };
}

/** The JS SDK renews a token at half its lifetime plus this offset, at the latest this long before expiry. */
const REFRESH_OFFSET_MS = 5 * 60_000;

/** At most one renewal of our own per this period: Play Integrity / App Attest calls are quota-limited. */
const MIN_RENEWAL_INTERVAL_MS = 5 * 60_000;

/** A timer may fire a moment early; without this the SDK would ask twice. */
const TIMER_TOLERANCE_MS = 1_000;

interface NativeToken {
  token: string;
  expireTimeMillis: number;
}

let nativePlugin: Promise<typeof import('@capacitor-firebase/app-check')> | undefined;
let nativeInit: Promise<void> | undefined;
let nativeForceNext = false;
let lastRenewalAt: number | undefined;

/**
 * Make the NEXT native token request bypass the native SDK's cache. The JS SDK calls a
 * CustomProvider without its forceRefresh flag, so a forced JS attestation after a
 * PERMISSION_DENIED would otherwise receive the very native token the backend just rejected.
 * Called by attest() in app-check.ts; harmless on web, where nothing reads it. One-shot so that
 * routine refreshes keep using the cache (Play Integrity / App Attest calls are quota-limited).
 */
export function requestNativeAppCheckRefresh(): void {
  nativeForceNext = true;
}

/**
 * Token from the native App Check SDK. The plugin is imported lazily (once, shared by concurrent
 * callers), so web bundles never load it. Initialisation is shared too, and a failed one is
 * forgotten so the next call retries instead of replaying the rejection.
 */
export async function getNativeAppCheckToken(debug: boolean, renew = false): Promise<NativeToken> {
  nativePlugin ??= import('@capacitor-firebase/app-check');
  const { FirebaseAppCheck } = await nativePlugin;
  nativeInit ??= FirebaseAppCheck.initialize({ debugToken: debug, isTokenAutoRefreshEnabled: true })
    .catch((ex: unknown) => {
      nativeInit = undefined;
      throw ex;
    });
  await nativeInit;
  const forceRefresh = renew || nativeForceNext;
  nativeForceNext = false;
  const result = await FirebaseAppCheck.getToken({ forceRefresh });
  return {
    token: result.token,
    expireTimeMillis: result.expireTimeMillis ?? Date.now() + FALLBACK_TOKEN_LIFETIME_MS,
  };
}

/**
 * True when the JS SDK would renew this token right away. Mirrors `createTokenRefresher` in
 * @firebase/app-check, including its fallback: no readable issue time counts as issued now.
 */
export function isNativeTokenRefreshDue({ token, expireTimeMillis }: NativeToken, now: number): boolean {
  const issuedAt = issuedAtMillis(token);
  const start = issuedAt !== undefined && issuedAt > 0 && issuedAt < now ? issuedAt : now;
  const refreshAt = Math.min(start + (expireTimeMillis - start) / 2 + REFRESH_OFFSET_MS, expireTimeMillis - REFRESH_OFFSET_MS);
  return now >= refreshAt - TIMER_TOLERANCE_MS;
}

/** The `iat` claim of a JWT in milliseconds, undefined when it cannot be read. */
function issuedAtMillis(token: string): number | undefined {
  try {
    const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { iat?: unknown };
    return typeof claims.iat === 'number' ? claims.iat * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `getToken` of ONE CustomProvider (one per Firebase app, each remembers what it handed out).
 *
 * The native SDK returns its cached token until 5 minutes before expiry, but the JS SDK wants a new
 * one from half the lifetime on, and re-asks with NO delay as long as it is handed a token that is
 * already due: thousands of calls per second, each one an IndexedDB write. With a 24 h lifetime that
 * went on for up to 12 h and drained an iPad (2026-12-23). Hence:
 * - a due token is renewed natively instead of being returned from the cache;
 * - when that is not possible, the same token is not handed out twice: rejecting makes the JS SDK
 *   keep its still valid token and retry with its own back-off (30 s and up).
 */
export function createNativeTokenSource(debug: boolean): () => Promise<NativeToken> {
  let lastIssued: string | undefined;
  return async () => {
    let result = await getNativeAppCheckToken(debug);
    if (isNativeTokenRefreshDue(result, Date.now())) {
      if (lastRenewalAt === undefined || Math.abs(Date.now() - lastRenewalAt) >= MIN_RENEWAL_INTERVAL_MS) {
        lastRenewalAt = Date.now();
        try {
          result = await getNativeAppCheckToken(debug, true);
        } catch (ex) {
          console.warn('createNativeTokenSource: App Check token not renewed:', ex);
        }
      }
      if (result.token === lastIssued) throw new Error('App Check: no newer native token available yet');
    }
    lastIssued = result.token;
    return result;
  };
}

/** Test-only: forget the shared native initialisation. */
export function resetNativeAppCheckForTests(): void {
  nativePlugin = undefined;
  nativeInit = undefined;
  nativeForceNext = false;
  lastRenewalAt = undefined;
}
