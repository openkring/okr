// apps/file-sync/src/remote/firebase.ts
//
// One Firebase session per tenant entry (spec 1.190 §5.1, §5.3): its own app instance, Auth with the
// Keychain persistence, App Check with a custom provider, Firestore, Storage and Functions.
//
// App Check and the mint call. The provider gets its tokens from the callable
// `mintFileSyncAppCheckToken` (`enforceAppCheck: false`), proving the caller with a Firebase ID token.
// That ID token must NOT come from the session's own Auth: Auth attaches an App Check token to its
// token-refresh request, App Check is busy waiting for this very provider, and both would wait for
// each other forever. So the provider copies the signed-in user into a second, App-Check-free app
// (`sync-<tenantId>-mint`, in-memory persistence) and takes the ID token from there, then calls the
// callable with a plain HTTPS request (the callable protocol: POST {data}, Bearer ID token).
import { deleteApp, type FirebaseApp, initializeApp } from 'firebase/app';
import { CustomProvider, initializeAppCheck } from 'firebase/app-check';
import {
  type Auth,
  connectAuthEmulator,
  inMemoryPersistence,
  initializeAuth,
  type Persistence,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut,
  updateCurrentUser,
  type User,
} from 'firebase/auth';
import { connectFirestoreEmulator, type Firestore, initializeFirestore } from 'firebase/firestore';
import { connectFunctionsEmulator, type Functions, getFunctions } from 'firebase/functions';
import { connectStorageEmulator, type FirebaseStorage, getStorage } from 'firebase/storage';

import { type FirebaseWebConfig, keychainAccount, type TenantEntry } from '../config';
import { DE } from '../i18n/de';
import { keychainPersistence } from '../auth/keychain-persistence';
import { keychainGet, KeychainUnavailableError } from '../keychain';

/** Region of every callable the sync uses (`mintFileSyncAppCheckToken`, `deleteGroupContent`, `updateGroupFolder`). */
export const FUNCTIONS_REGION = 'europe-west6';
export const MINT_FUNCTION = 'mintFileSyncAppCheckToken';
/** Trades a one-time code from the app («Mac verbinden») for a sign-in (spec §5.3). */
export const REDEEM_FUNCTION = 'redeemFileSyncLoginCode';
/** A mint request that takes longer than this counts as failed. */
export const MINT_TIMEOUT_MS = 15_000;

export interface AppCheckTokenResult {
  token: string;
  expireTimeMillis: number;
}

/** Exchanges a Firebase ID token for an App Check token. */
export type MintFn = (idToken: string) => Promise<AppCheckTokenResult>;

export interface TenantSession {
  tenantId: string;
  /** The Keychain account, `<tenantId>:<email>`. */
  account: string;
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  storage: FirebaseStorage;
  functions: Functions;
  /**
   * False while the latest App Check mint failed. Then the enforced backend answers every request
   * with permission-denied, which must not be read as «refused» or «other tenant» (see
   * RemoteUnavailableError). True before the first mint and for sessions without App Check.
   */
  appCheckHealthy(): boolean;
  /** The latest Keychain failure other than «no item» (e.g. a locked Keychain), if any. */
  keychainError(): KeychainUnavailableError | undefined;
  /** Releases both app instances. */
  close(): Promise<void>;
}

export interface SessionOptions {
  /** The Auth persistence class; default: the Keychain item of this entry's account. */
  persistence?: Persistence;
  /** Whether to initialise App Check; default: only when no emulator host is configured. */
  appCheck?: boolean;
  /** The token exchange; default: the `mintFileSyncAppCheckToken` callable over HTTPS. */
  mint?: MintFn;
  /**
   * The App Check token handed out with a login code. Auth enforces App Check on the sign-in itself,
   * before anybody is signed in to mint with; this token covers exactly that first request.
   */
  bootstrapAppCheck?: AppCheckTokenResult;
}

/** The HTTPS endpoint of a callable (or its emulator twin). */
export function callableUrl(cfg: FirebaseWebConfig, name: string): string {
  const emulator = cfg.emulator?.functions;
  return emulator
    ? `http://${emulator}/${cfg.projectId}/${FUNCTIONS_REGION}/${name}`
    : `https://${FUNCTIONS_REGION}-${cfg.projectId}.cloudfunctions.net/${name}`;
}

/** The HTTPS endpoint of the mint callable (or its emulator twin). */
export function mintUrl(cfg: FirebaseWebConfig): string {
  return callableUrl(cfg, MINT_FUNCTION);
}

// ── Start-up App Check (2026-12-02, first real run against scs) ──────────────────────────────────
// At start Firebase Auth reloads the stored user (accounts:lookup), and Auth enforces App Check on that
// call. Our provider mints with the signed-in user's ID token, but Auth has no current user until the
// reload succeeded — and on any non-network failure Auth deletes the stored session. So before Auth has
// a user, the provider mints with the ID token of the session stored in the Keychain.

/** Refresh a stored ID token this long before it expires. */
const BOOTSTRAP_MIN_VALIDITY_MS = 5 * 60 * 1000;

/** The user Firebase Auth persisted for this app, read from the raw Keychain map; undefined if none. */
export function storedAuthUser(rawMap: string | undefined, apiKey: string, appName: string): unknown {
  if (!rawMap) return undefined;
  try {
    const map = JSON.parse(rawMap) as Record<string, unknown>;
    return map?.[`firebase:authUser:${apiKey}:${appName}`] ?? undefined;
  } catch {
    return undefined;
  }
}

/** An ID token of the stored user: its own while valid for five more minutes, else a refreshed one. */
export async function bootstrapIdToken(stored: unknown, now: number, refresh: (refreshToken: string) => Promise<string>): Promise<string | undefined> {
  const sts = (stored as { stsTokenManager?: { accessToken?: unknown; refreshToken?: unknown; expirationTime?: unknown } } | undefined)?.stsTokenManager;
  if (typeof sts?.accessToken === 'string' && typeof sts.expirationTime === 'number' && sts.expirationTime - now > BOOTSTRAP_MIN_VALIDITY_MS) {
    return sts.accessToken;
  }
  return typeof sts?.refreshToken === 'string' ? refresh(sts.refreshToken) : undefined;
}

/** Exchanges a refresh token for a new ID token (securetoken REST, or the Auth emulator). */
export async function refreshIdToken(cfg: FirebaseWebConfig, refreshToken: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const host = cfg.emulator?.auth ? `http://${cfg.emulator.auth}/securetoken.googleapis.com` : 'https://securetoken.googleapis.com';
  const response = await fetchFn(`${host}/v1/token?key=${encodeURIComponent(cfg.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
    signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => undefined)) as { id_token?: unknown; error?: { message?: unknown } } | undefined;
  if (!response.ok || typeof body?.id_token !== 'string') throw new Error(`token refresh failed: ${String(body?.error?.message ?? response.status)}`);
  return body.id_token;
}

/** What `redeemFileSyncLoginCode` hands out for a valid code. */
export interface RedeemedLogin {
  customToken: string;
  appCheck: AppCheckTokenResult;
  email: string;
}

/**
 * Trades a login code for a sign-in. Rejects with an Error whose `code` is `code/<status>` (e.g.
 * `code/not-found`, `code/deadline-exceeded`) or `code/unreachable`. The code is used up either way,
 * except for `code/resource-exhausted` (redeeming is paused after a burst of wrong codes) and `code/permission-denied`
 * of a sign-in from a country the tenant blocks: those keep the code.
 */
export async function redeemLoginCode(cfg: FirebaseWebConfig, tenantId: string, code: string, fetchFn: typeof fetch = fetch): Promise<RedeemedLogin> {
  let response: Response;
  try {
    response = await fetchFn(callableUrl(cfg, REDEEM_FUNCTION), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { code, tenantId } }),
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
    });
  } catch {
    // the request never arrived: the code is still good
    throw Object.assign(new Error('redeem failed'), { code: 'code/unreachable' });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // the server answered, but not as the callable (e.g. an overload page): the code may be used up
    throw Object.assign(new Error('redeem failed'), { code: 'code/server-error' });
  }
  const record = (typeof body === 'object' && body !== null ? body : {}) as { result?: Record<string, unknown>; error?: { status?: unknown } };
  if (record.error) throw Object.assign(new Error('redeem refused'), { code: `code/${String(record.error.status ?? 'unknown').toLowerCase().replace(/_/g, '-')}` });
  const r = record.result ?? {};
  if (typeof r['customToken'] !== 'string' || typeof r['appCheckToken'] !== 'string' || typeof r['appCheckExpireTimeMillis'] !== 'number' || typeof r['email'] !== 'string' || r['email'] === '') {
    throw Object.assign(new Error('redeem malformed'), { code: 'code/malformed' });
  }
  return { customToken: r['customToken'], appCheck: { token: r['appCheckToken'], expireTimeMillis: r['appCheckExpireTimeMillis'] }, email: r['email'] };
}

/** Reads a callable response body: `{ result }` on success, `{ error: { status, message } }` on failure. */
export function parseMintResponse(body: unknown): AppCheckTokenResult {
  const record = (typeof body === 'object' && body !== null ? body : {}) as { result?: unknown; error?: { status?: unknown } };
  if (record.error) throw new Error(DE.remote.appCheckFailed(String(record.error.status ?? 'UNKNOWN')));
  const result = record.result as Partial<AppCheckTokenResult> | undefined;
  if (!result || typeof result.token !== 'string' || typeof result.expireTimeMillis !== 'number') {
    throw new Error(DE.remote.appCheckFailed('MALFORMED'));
  }
  return { token: result.token, expireTimeMillis: result.expireTimeMillis };
}

/** Remembers whether the latest mint succeeded. */
export class MintHealth {
  private lastError?: Error;
  private lastAt?: number;

  public healthy(): boolean {
    return this.lastError === undefined;
  }

  /** The latest failure and when it happened; undefined while healthy. */
  public failure(): { error: Error; at: number } | undefined {
    return this.lastError && this.lastAt !== undefined ? { error: this.lastError, at: this.lastAt } : undefined;
  }

  public succeeded(): void {
    this.lastError = undefined;
    this.lastAt = Date.now();
  }

  public failed(error: unknown): void {
    this.lastError = error instanceof Error ? error : new Error(String(error));
    this.lastAt = Date.now();
  }
}

/** Runs one token request and records its outcome on `health` (the error is rethrown). */
export async function trackMint(health: MintHealth, request: () => Promise<AppCheckTokenResult>): Promise<AppCheckTokenResult> {
  try {
    const result = await request();
    health.succeeded();
    return result;
  } catch (error) {
    health.failed(error);
    throw error;
  }
}

export interface HttpsMintOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** The default token exchange: the callable over HTTPS, without an App Check token of its own. */
export function httpsMint(cfg: FirebaseWebConfig, options: HttpsMintOptions = {}): MintFn {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? MINT_TIMEOUT_MS;
  return async (idToken) => {
    const response = await fetchFn(mintUrl(cfg), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ data: {} }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error(DE.remote.appCheckFailed(`HTTP ${response.status}`));
    }
    return parseMintResponse(body);
  };
}

function usesEmulator(cfg: FirebaseWebConfig): boolean {
  return !!cfg.emulator && Object.values(cfg.emulator).some((host) => !!host);
}

function webOptions(cfg: FirebaseWebConfig) {
  return { apiKey: cfg.apiKey, authDomain: cfg.authDomain, projectId: cfg.projectId, storageBucket: cfg.storageBucket, appId: cfg.appId };
}

function splitHost(hostPort: string): [string, number] {
  const at = hostPort.lastIndexOf(':');
  return [hostPort.slice(0, at), Number(hostPort.slice(at + 1))];
}

/** Opens the session of one tenant entry. Call `auth.authStateReady()` before reading `currentUser`. */
export function openSession(entry: TenantEntry, options: SessionOptions = {}): TenantSession {
  const cfg = entry.firebase;
  const account = keychainAccount(entry);
  const app = initializeApp(webOptions(cfg), `sync-${entry.tenantId}`);
  const mintApp = initializeApp(webOptions(cfg), `sync-${entry.tenantId}-mint`);
  const mintAuth = initializeAuth(mintApp, { persistence: inMemoryPersistence });

  let keychainError: KeychainUnavailableError | undefined;
  const persistence =
    options.persistence ??
    keychainPersistence(account, undefined, (error) => {
      keychainError = error;
    });
  const auth = initializeAuth(app, { persistence });
  const health = new MintHealth();

  // App Check before Firestore and Storage, so they carry a token from their first request (Auth
  // looks App Check up per request).
  if (options.appCheck ?? !usesEmulator(cfg)) {
    const mint = options.mint ?? httpsMint(cfg);
    initializeAppCheck(app, {
      provider: new CustomProvider({
        getToken: () =>
          trackMint(health, async () => {
            const user = auth.currentUser;
            if (!user && options.bootstrapAppCheck) return options.bootstrapAppCheck;
            if (!user && !options.persistence) {
              // Auth's start-up reload needs App Check before Auth has a user: use the stored session
              const stored = storedAuthUser(await keychainGet(account), cfg.apiKey, app.name);
              const idToken = await bootstrapIdToken(stored, Date.now(), (rt) => refreshIdToken(cfg, rt));
              if (idToken) return mint(idToken);
            }
            if (!user) throw new Error(DE.remote.notSignedIn(entry.tenantId));
            if (mintAuth.currentUser?.uid !== user.uid) await updateCurrentUser(mintAuth, user);
            const idToken = await (mintAuth.currentUser as User).getIdToken();
            return mint(idToken);
          }),
      }),
      isTokenAutoRefreshEnabled: true,
    });
  }

  const db = initializeFirestore(app, { ignoreUndefinedProperties: true });
  const storage = getStorage(app);
  const functions = getFunctions(app, FUNCTIONS_REGION);

  const emulator = cfg.emulator;
  if (emulator?.auth) {
    connectAuthEmulator(auth, `http://${emulator.auth}`, { disableWarnings: true });
    connectAuthEmulator(mintAuth, `http://${emulator.auth}`, { disableWarnings: true });
  }
  if (emulator?.firestore) connectFirestoreEmulator(db, ...splitHost(emulator.firestore));
  if (emulator?.storage) connectStorageEmulator(storage, ...splitHost(emulator.storage));
  if (emulator?.functions) connectFunctionsEmulator(functions, ...splitHost(emulator.functions));

  return {
    tenantId: entry.tenantId,
    account,
    app,
    auth,
    db,
    storage,
    functions,
    appCheckHealthy: () => health.healthy(),
    keychainError: () => keychainError,
    close: async () => {
      await deleteApp(mintApp);
      await deleteApp(app);
    },
  };
}

/**
 * Signs in with email and password (spec §5.3: email only). The password is used for this one call
 * and never stored; the Keychain persistence keeps the resulting session.
 */
export async function signIn(session: TenantSession, email: string, password: string): Promise<User> {
  return (await signInWithEmailAndPassword(session.auth, email, password)).user;
}

/** Signs in with the custom token of a redeemed login code; the Keychain persistence keeps the session. */
export async function signInWithLoginToken(session: TenantSession, customToken: string): Promise<User> {
  return (await signInWithCustomToken(session.auth, customToken)).user;
}

/** The user restored from the Keychain, or undefined when this account is not signed in. */
export async function restoredUser(session: TenantSession): Promise<User | undefined> {
  await session.auth.authStateReady();
  return session.auth.currentUser ?? undefined;
}

/** Signs out; the Keychain persistence deletes the stored session. */
export async function signOutSession(session: TenantSession): Promise<void> {
  await signOut(session.auth);
}
