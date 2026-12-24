// libs/session/data-access/src/lib/session.service.ts
import { inject, Injectable, PLATFORM_ID } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { activeFirebaseApp, ensureAppCheckToken, ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { OsName, SessionCollection, SessionModel, UserModel } from '@okr/shared-models';
import { CURRENT_APP_VERSION, getBrowser, isBrowser, isIOS, isAndroid, isMacOS, isNativePlatform, isSafari } from '@okr/shared-util-angular';
import { DateFormat, getTodayStr, isUserOfTenant } from '@okr/shared-util-core';
import { getSessionIndex } from '@okr/session-util';

/** Region of the registerSession callable (apps/functions/src/security/register-session.ts). */
const REGISTER_SESSION_REGION = 'europe-west6';

/** Request of the registerSession callable (spec 1.228 §4.2). */
interface RegisterSessionRequest {
  phase: 'start' | 'heartbeat';
  sessionKey?: string;
  tenantId: string;
  browser: SessionModel['browser'];
  os: OsName;
  platform: 'web' | 'ios' | 'android';
  appVersion: string;
}

@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);
  private readonly platformId = inject(PLATFORM_ID);

  private session: SessionModel | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** a user signed in before the session was recorded; applied once startSession() has a key */
  private pendingUser: UserModel | null = null;
  private startInFlight = false;
  private readonly HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000; // must stay < 30-min orphan cleanup threshold
  // Backoff between attestation attempts on session start. Attestation is slowest exactly when it
  // matters here — a cold load on a domain with no cached App Check token.
  private readonly START_RETRY_DELAYS_MS = [2000, 10000];

  public get hasActiveSession(): boolean {
    return this.session !== null && !!this.session.okey;
  }

  public async startSession(): Promise<void> {
    if (!isBrowser(this.platformId)) return;
    if (this.hasActiveSession || this.startInFlight) return;
    this.startInFlight = true;

    try {
      const session = new SessionModel(this.env.tenantId);
      session.isActive = true;
      session.browser = getBrowser();
      session.os = this.detectOs();
      session.appVersion = CURRENT_APP_VERSION;

      // App Check is ENFORCED on Firestore and its token is refreshed by a timer that a
      // backgrounded tab does not get — Safari suspends timers in hidden tabs. startSession() is
      // also the FIRST Firestore request of a cold load, i.e. the one most likely to run before
      // attestation has finished. Without a valid token the SDK sends a placeholder one and the
      // backend answers PERMISSION_DENIED, which Firestore does not retry — a doomed write that
      // only produced Sentry noise (SCS-8M). So we never write without a token: we wait for
      // attestation, and if it is blocked or slow we back off and try again instead.
      for (let attempt = 0; attempt <= this.START_RETRY_DELAYS_MS.length; attempt++) {
        if (attempt > 0) await this.delay(this.START_RETRY_DELAYS_MS[attempt - 1]);
        if (!await ensureAppCheckToken()) continue;

        // stamped here, not before the loop, so the session starts when it is actually recorded
        session.startedAt = getTodayStr(DateFormat.StoreDateTime);
        session.lastSeenAt = session.startedAt;
        session.index = getSessionIndex(session);
        // the server records the session with the country and network of the caller (spec 1.228);
        // if the callable is unavailable, today's direct write keeps sessions from disappearing
        // (the rules refuse a client-set country/asn/endedBy, so the fallback payload leaves them out)
        const key = await this.register('start', session) ?? await this.firestoreService.createModel<SessionModel>(
          SessionCollection, this.withoutServerFields(session), undefined, undefined, undefined, true);
        // With a valid token a rejection is a real failure (already reported to Sentry by
        // FirestoreService) — retrying it would only report it again.
        if (key) {
          session.okey = key;
          this.session = session;
          this.startHeartbeat();
          const pending = this.pendingUser;
          if (pending) await this.upgradeSession(pending);
        }
        return;
      }
    } finally {
      this.startInFlight = false;
    }
  }

  public async upgradeSession(user: UserModel): Promise<void> {
    // a login of another tenant: registerSession refuses it (one more denied call, spec 1.228 D2), and AppStore signs it out
    if (!isUserOfTenant(user, this.env.tenantId)) return;
    // the bootstrap effect fires while startSession() is still in flight: keep the user for then (BKA-D)
    if (!this.session) { this.pendingUser = user; return; }
    this.pendingUser = null;
    if (this.session.userKey === user.okey) return;  // already upgraded, skip redundant write
    this.session.userKey = user.okey;
    this.session.userEmail = user.loginEmail;
    this.session.index = getSessionIndex(this.session);
    // No backoff needed here: the fields are already on the in-memory session, so the next
    // heartbeat (≤ 5 min) writes them anyway if this attempt is skipped for a missing token.
    // An early heartbeat lets the server attach the session to the signed-in user and check it.
    await this.beat(this.session);
  }

  public async endSession(): Promise<void> {
    // also without a session: a login still waiting here would be put on the next, anonymous session
    // after a sign-out, and the rules refuse that session's close-out (BKA-D)
    this.pendingUser = null;
    if (!this.session) return;
    const session = this.session;
    this.session = null;
    this.stopHeartbeat();

    const endedAt = getTodayStr(DateFormat.StoreDateTime);
    session.isActive = false;
    session.endedAt = endedAt;
    session.durationSeconds = this.calcDurationSeconds(session.startedAt, endedAt);
    session.index = getSessionIndex(session);

    let beaconSent = false;
    if (isSafari() || isIOS()) {
      this.sendBeacon(session);
      beaconSent = true;
    }
    // The page is going away, so there is no time to back off and retry. If attestation is not
    // ready, hand the close-out to the endSession function instead of firing a write that the
    // backend will reject — and if even that is not possible, the 30-min orphan cleanup closes
    // the session server-side.
    if (!await this.writeSession(session) && !beaconSent) {
      this.sendBeacon(session);
    }
  }

  private async heartbeat(): Promise<void> {
    if (!this.session) return;
    this.session.lastSeenAt = getTodayStr(DateFormat.StoreDateTime);
    // A skipped beat is retried by the next one, well inside the 30-min orphan threshold.
    await this.beat(this.session);
  }

  /**
   * A heartbeat through the registerSession callable, else the direct write. The server may answer
   * with another key (the old session was not ours to continue); the client then continues that one.
   */
  private async beat(session: SessionModel): Promise<void> {
    if (!await ensureAppCheckToken()) return;
    const key = await this.register('heartbeat', session);
    if (key) {
      if (key !== session.okey) {
        // a fresh server session: it started now, so a later fallback write must not carry the old start
        session.okey = key;
        session.startedAt = session.lastSeenAt;
      }
      return;
    }
    await this.writeSession(session);
  }

  /**
   * Calls registerSession (spec 1.228 §4.2); the caller's identity comes from its ID token, never
   * from this request. Returns the session key, or undefined on any error (the caller then writes
   * directly, as before the callable existed).
   */
  private async register(phase: RegisterSessionRequest['phase'], session: SessionModel): Promise<string | undefined> {
    try {
      const callable = httpsCallable<RegisterSessionRequest, { sessionKey: string }>(
        getFunctions(activeFirebaseApp(), REGISTER_SESSION_REGION), 'registerSession');
      const request: RegisterSessionRequest = {
        phase,
        tenantId: this.env.tenantId,
        browser: session.browser,
        os: session.os,
        platform: this.detectPlatform(),
        appVersion: session.appVersion,
      };
      if (phase === 'heartbeat') request.sessionKey = session.okey;
      const key = (await callable(request)).data?.sessionKey;
      return typeof key === 'string' && key.length > 0 ? key : undefined;
    } catch {
      return undefined;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /**
   * Update the session document, but only when App Check really has a token. Without one the
   * request goes out with a placeholder token and the backend answers PERMISSION_DENIED — the
   * same doomed write that startSession() avoids (SCS-8M). Every caller here writes state that
   * is either repeated by the next write or recoverable server-side, so skipping is safe.
   * @return true when the update was written
   */
  private async writeSession(session: SessionModel): Promise<boolean> {
    if (!await ensureAppCheckToken()) return false;
    // country and asn belong to the server (spec 1.228): a partial update without them keeps its values
    const clientFields: Partial<SessionModel> = this.withoutServerFields(session);
    // never blank the owner: registerSession may have stamped the uid while this copy still has ''
    // (the rules refuse a userKey change to anything but the caller's uid — BKA-D)
    if (!clientFields.userKey) {
      delete clientFields.userKey;
      delete clientFields.userEmail;
    }
    const key = await this.firestoreService.updateModel<SessionModel>(
      SessionCollection, clientFields as SessionModel, false, undefined, undefined, undefined, true);
    return key !== undefined;
  }

  private withoutServerFields(session: SessionModel): SessionModel {
    const clientFields: Partial<SessionModel> = { ...session };
    delete clientFields.country;
    delete clientFields.asn;
    delete clientFields.endedBy; // set by the operator's force logout only (spec 1.228)
    return clientFields as SessionModel;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private detectPlatform(): RegisterSessionRequest['platform'] {
    if (!isNativePlatform()) return 'web';
    return isIOS() ? 'ios' : 'android';
  }

  private detectOs(): OsName {
    if (isIOS()) return 'ios';
    if (isAndroid()) return 'android';
    if (isMacOS()) return 'macos';
    if (typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent)) return 'windows';
    return 'other';
  }

  private calcDurationSeconds(startedAt: string, endedAt: string): number {
    if (!startedAt || !endedAt || startedAt.length < 14 || endedAt.length < 14) return 0;
    const parse = (sdt: string): number => {
      const y = +sdt.slice(0, 4), mo = +sdt.slice(4, 6) - 1;
      const d = +sdt.slice(6, 8), h = +sdt.slice(8, 10);
      const m = +sdt.slice(10, 12), s = +sdt.slice(12, 14);
      return new Date(y, mo, d, h, m, s).getTime();
    };
    return Math.max(0, Math.floor((parse(endedAt) - parse(startedAt)) / 1000));
  }

  private sendBeacon(session: SessionModel): void {
    if (typeof fetch === 'undefined') return;
    const region = 'europe-west6';
    const projectId = this.env.firebase.projectId;
    const url = `https://${region}-${projectId}.cloudfunctions.net/endSession`;
    const payload = JSON.stringify({ sessionKey: session.okey, tenantId: this.env.tenantId });
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
      credentials: 'omit',
    }).catch(() => { /* best-effort on unload */ });
  }
}
