import { computed, inject, Injectable, signal } from '@angular/core';
import { captureMessage } from '@sentry/angular';
import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import { Auth, getAuth, initializeAuth, signOut } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp, authPersistence, ENV, ensureAppCheckFor, firebaseSessionKey, readSavedTenantIds } from '@okr/shared-config';
import { portalIconBadge, type PushTokenPlatform } from '@okr/shared-util-core';

/** A saved tenant's count as the server reported it; `null` while its app never wrote the ledger. */
export type PortalBadges = Record<string, number | null>;

interface SyncRequest {
  token?: string;
  platform?: PushTokenPlatform;
  accounts: string[];
  remove?: string[];
}

/** A refresh for the counts alone is skipped when the last one is younger than this. */
const REFRESH_MIN_INTERVAL_MS = 5 * 60_000;

/** Never throws: reading `localStorage` itself throws where site data is blocked. */
function deviceStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The tenants with a stored login on this device: the app names in Auth's localStorage keys
 * (`firebase:authUser:<apiKey>:<appName>`). Names only, never a value. Never throws.
 */
function storedLoginApps(): string[] {
  try {
    const storage = deviceStorage();
    if (!storage) return [];
    return Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '')
      .filter((key) => key.startsWith('firebase:authUser:'))
      .map((key) => key.slice(key.lastIndexOf(':') + 1))
      .sort();
  } catch {
    return [];
  }
}

/** Whether a login of this tenant is stored under THIS build's API key, the only one Auth looks up. Never throws. */
function isStoredForBuild(apiKey: string, tenantId: string): boolean {
  try {
    return !!deviceStorage()?.getItem(firebaseSessionKey(apiKey, tenantId));
  } catch {
    return false;
  }
}

/**
 * The iOS portal's device registration and the other tenants' counts (spec 1.179 §7, design
 * 2026-12-13-kring-portal-push-badge-design §4–§6). Only active in runtime mode; in a tenant app
 * every method is a no-op and the signals stay empty.
 *
 * The portal keeps one Firebase app (and Auth session) per tenant; only the open tenant has
 * Firestore. To put the device's FCM token on every signed-in account, this service opens the
 * OTHER saved tenants' apps with Auth only (same persistence as their own start, so their stored
 * session is found), takes an ID token of each signed-in one, and hands them to the callable
 * `syncPortalDevice`, which verifies them, writes the token and returns each account's badge sum.
 */
@Injectable({ providedIn: 'root' })
export class PortalDeviceService {
  private readonly env = inject(ENV);
  public readonly isPortal = this.env.tenantMode === 'runtime';

  /** The other tenants' counts from the last sync (the open tenant's own is `own`). */
  public readonly others = signal<PortalBadges>({});
  /** The open tenant's live total, published by the foreground badge writer once all parts loaded. */
  public readonly own = signal<number | undefined>(undefined);
  /** What the app icon shows: own live total plus the others' counts. */
  public readonly iconBadge = computed(() => portalIconBadge(this.own(), this.others(), this.env.tenantId));

  private token: string | undefined;
  private platform: PushTokenPlatform | undefined;
  private lastSyncAt = 0;
  private inFlight: Promise<void> | undefined;
  private readonly auths = new Map<string, Promise<Auth | undefined>>();

  /** The open tenant's count for `tenantId`: `own` for itself, else the last synced value. */
  public countFor(tenantId: string): number | null | undefined {
    return tenantId === this.env.tenantId ? this.own() : this.others()[tenantId];
  }

  /** After a token was saved on the open account: put it on every other signed-in account too. */
  public registerToken(token: string, platform: PushTokenPlatform): Promise<void> {
    if (!this.isPortal || !token) return Promise.resolve();
    this.token = token;
    this.platform = platform;
    return this.sync(true);
  }

  /** The counts (and the token, if known), at most every 5 min unless `force`. Never throws. */
  public refresh(force = false): Promise<void> {
    if (!this.isPortal) return Promise.resolve();
    if (!force && Date.now() - this.lastSyncAt < REFRESH_MIN_INTERVAL_MS) return Promise.resolve();
    return this.sync(force);
  }

  /**
   * «Abmelden» of a saved tenant that is not open (design §6): its token doc and its Matrix pusher go
   * on the server, then its session on this device. Returns false when the tenant has no session.
   */
  public async signOutTenant(tenantId: string): Promise<boolean> {
    if (!this.isPortal || tenantId === this.env.tenantId) return false;
    const auth = await this.authOf(tenantId);
    if (!auth) return false;
    const idToken = await this.idTokenOf(auth);
    if (!idToken) return false;
    try {
      await this.call({ ...(this.token ? { token: this.token } : {}), accounts: [], remove: [idToken] });
    } catch (err) {
      console.warn('PortalDeviceService.signOutTenant: server step failed (signing out anyway):', err);
    }
    await signOut(auth).catch((err) => console.warn('PortalDeviceService.signOutTenant: signOut failed:', err));
    const next = { ...this.others() };
    delete next[tenantId];
    this.others.set(next);
    return true;
  }

  /** Whether a saved tenant still has a signed-in session on this device. */
  public async hasSession(tenantId: string): Promise<boolean> {
    if (!this.isPortal) return false;
    if (tenantId === this.env.tenantId) return true;
    const auth = await this.authOf(tenantId);
    if (!auth) return false;
    await auth.authStateReady();
    return !!auth.currentUser;
  }

  private sync(force: boolean): Promise<void> {
    if (this.inFlight && !force) return this.inFlight;
    const run = (async () => {
      try {
        const others = readSavedTenantIds(deviceStorage()).filter((id) => id !== this.env.tenantId);
        const idTokens = (await Promise.all(others.map(async (id) => {
          const auth = await this.authOf(id);
          return auth ? this.idTokenOf(auth) : undefined;
        }))).filter((t): t is string => !!t);
        const badges = await this.call({
          ...(this.token ? { token: this.token } : {}),
          ...(this.platform ? { platform: this.platform } : {}),
          accounts: idTokens,
        });
        const next: PortalBadges = {};
        for (const b of badges) if (b.tenantId !== this.env.tenantId) next[b.tenantId] = b.count;
        this.others.set(next);
        this.lastSyncAt = Date.now();
      } catch (err) {
        console.warn('PortalDeviceService: device sync failed (non-critical):', err);
      }
    })();
    this.inFlight = run.finally(() => { if (this.inFlight === run) this.inFlight = undefined; });
    return this.inFlight;
  }

  private async call(request: SyncRequest): Promise<{ tenantId: string; count: number | null }[]> {
    const fn = httpsCallable<SyncRequest, { badges: { tenantId: string; count: number | null }[] }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'syncPortalDevice');
    return (await fn(request)).data.badges ?? [];
  }

  /**
   * The Auth of a saved tenant's Firebase app (named after the tenant, as its own start names it).
   * App Check comes first (see `ensureAppCheckFor`): without it the server refuses the login and
   * Auth deletes it. Undefined when it cannot be opened now; the next call tries again.
   */
  private authOf(tenantId: string): Promise<Auth | undefined> {
    let opening = this.auths.get(tenantId);
    if (!opening) {
      opening = this.openAuth(tenantId).catch((err) => {
        console.warn('PortalDeviceService: opening a saved session failed:', err);
        this.auths.delete(tenantId);
        return undefined;
      });
      this.auths.set(tenantId, opening);
    }
    return opening;
  }

  private async openAuth(tenantId: string): Promise<Auth> {
    const app: FirebaseApp = getApps().find((a) => a.name === tenantId) ?? initializeApp(this.env.firebase, tenantId);
    const storedBefore = storedLoginApps();
    const matchBefore = isStoredForBuild(this.env.firebase.apiKey, tenantId);
    const started = Date.now();
    try {
      await ensureAppCheckFor(app, this.env);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? (err as Error)?.message ?? 'unknown';
      this.report(tenantId, { check: String(code), storedBefore, matchBefore, ms: Date.now() - started });
      throw err;
    }
    let auth: Auth;
    try {
      auth = initializeAuth(app, { persistence: authPersistence() });
    } catch {
      auth = getAuth(app); // already initialised in this start
    }
    void auth.authStateReady()
      .then(() => this.report(tenantId, {
        check: 'ok', signedIn: !!auth.currentUser, storedBefore, storedAfter: storedLoginApps(),
        matchBefore, matchAfter: isStoredForBuild(this.env.firebase.apiKey, tenantId), ms: Date.now() - started,
      }))
      .catch(() => undefined);
    return auth;
  }

  /**
   * TEMPORARY (1.179 device test, 2026-12-23): the saved login of another tenant is not found on the
   * device although build 11 attests it first. One report per opened tenant tells whether App Check
   * fails, the login is not stored, or Auth drops it. Remove once a restore is confirmed.
   * KRING-1A: the build's API key changed on 2026-12-23, so a login stored under the old key is in
   * `storedBefore` but `matchBefore` is false.
   * The message names the tenant because Sentry drops an event whose message equals the previous one
   * (dedupe integration), which hid every tenant but the first; the fingerprint keeps one issue.
   * Extras avoid «auth», «token» and «key» in their names: Sentry may filter them.
   */
  private report(tenantId: string, extra: Record<string, unknown>): void {
    captureMessage(`portal saved login: ${tenantId}`, {
      fingerprint: ['portal-saved-login'],
      level: 'info',
      extra: { tenantId, openTenant: this.env.tenantId, localOnly: authPersistence().length === 1, ...extra },
    });
  }

  private async idTokenOf(auth: Auth): Promise<string | undefined> {
    try {
      await auth.authStateReady();
      return await auth.currentUser?.getIdToken();
    } catch {
      return undefined; // expired beyond refresh, offline: this tenant is skipped this time
    }
  }
}
