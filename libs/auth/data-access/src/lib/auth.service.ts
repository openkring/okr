import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AlertController } from '@ionic/angular';
import { browserLocalPersistence, confirmPasswordReset, setPersistence, signInWithCustomToken, signInWithEmailAndPassword, signOut, verifyPasswordResetCode } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { doc, getDoc } from 'firebase/firestore';

import { AUTH, ENV, FIRESTORE, activeFirebaseApp } from '@okr/shared-config';
import { AuthCredentials, UserCollection, UserModel } from '@okr/shared-models';
import { AlertService, clearOfflineAreasOfUser, clearSharedFiles, confirm, navigateByUrl } from '@okr/shared-util-angular';
import { clearOfflineSnapshots, die, isUserOfTenant, warn } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';
import { ActivityService } from '@okr/activity-data-access';
import { FcmService } from '@okr/shared-data-access';
import { isLoginIdInput, normalizeLoginIdInput } from '@okr/user-util';
import { LoginFailure, PwdResetFailure, PwdResetResult, WRONG_TENANT_LOGIN, passkeyErrorKind, toLoginFailure, toPwdResetFailure } from '@okr/auth-util';

import { PFX } from './scope';
import { PasskeyService, PreparedLogin } from './passkey.service';

/** How long logout waits for its audit entry before signing out anyway (offline, see logout()). */
const LOGOUT_AUDIT_TIMEOUT_MS = 2000;
/** Per device (spec 1.120 D5): the post-login passkey offer is shown once, then never again. */
const PASSKEY_OFFERED_KEY = 'okr.passkeyOffered';

/**
 * This provider centralizes the authentication functions
 * so that it is available several times by calling it from the provider.
 * This authentication implementation connects to a Firebase back-end with email/pwd authentication.
 * see: https://medium.com/javascript-in-plain-english/how-to-add-firebase
 * -authentication-to-pwa-or-angular-project-using-angularfire-83a8f61d367c
 * or Josh Morony: Creating Ionic Apps Angular Expert (chapter 4 CamperChat, p700)
 * 11.7.2023/bk rewriting to use signals
 * 12.8.2023/bk adding DataState and upgrading to AngularFire 7.6 with new API
 * 18.11.2023/bk rewriting to use rxfire
 * 21.11.2023/bk moved user related state into UserService and AuthorizationService
 * 30.8.2024/bk replaced ngxtension/connect with redux-like pattern (see https://www.youtube.com/watch?v=rHQa4SpekaA )
 * 26.1.2025/bk replaced with ngrx signal store
 */
@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly auth = inject(AUTH);
  private readonly firestore = inject(FIRESTORE);
  private readonly env = inject(ENV);
  private readonly router = inject(Router);
  private readonly alertService = inject(AlertService);
  private readonly alertController = inject(AlertController);
  private readonly activityService = inject(ActivityService);
  private readonly passkeyService = inject(PasskeyService);
  private readonly fcmService = inject(FcmService);
  private readonly i18n = inject(I18nService).translateAll({
    login_conf:     PFX + 'login.conf',
    login_error:    PFX + 'login.error',
    login_wrongCredentials: PFX + 'login.wrongCredentials',
    login_invalidEmail:     PFX + 'login.invalidEmail',
    login_disabled:         PFX + 'login.disabled',
    login_tooManyAttempts:  PFX + 'login.tooManyAttempts',
    login_network:          PFX + 'login.network',
    login_wrongTenant:      PFX + 'login.wrongTenant',
    pwdreset_conf:  PFX + 'pwdreset.conf',
    pwdreset_error: PFX + 'pwdreset.error',
    logout_conf:    PFX + 'logout.conf',
    logout_error:   PFX + 'logout.error',
    logout_confirm: PFX + 'logout.confirm',
    passkey_login_error: '@auth/feature.passkey.login.error',
    passkey_prompt_message: '@auth/feature.passkey.prompt.message',
    passkey_prompt_setup:   '@auth/feature.passkey.prompt.setup',
    passkey_prompt_later:   '@auth/feature.passkey.prompt.later',
    passkey_added:          '@auth/feature.passkey.added',
  });

  /*-------------------------- login / logout / password reset --------------------------------*/
  /**
   * Login a returning user with already existing credentials.
   * @param credentials the login credentials of the user (email and password)
   * @param rootUrl the URL to navigate to after successful login
   * @param loginUrl the URL to navigate to in case of an error
   * @param passwort the user password
   */
  public async login(credentials: AuthCredentials, rootUrl: string, loginUrl: string): Promise<void> {
    try {
      if (!credentials.loginEmail || credentials.loginEmail.length === 0 || !credentials.loginPassword || credentials.loginPassword.length === 0) die('AuthService.login: email and password are mandatory.');
      /*  browserLocalPersistence indicates that the state will be persisted even when the browser window is closed. 
          An explicit sign out is needed to clear that state. 
          Note that Firebase Auth web sessions are single host origin and will be persisted for a single domain only.
          see: https://firebase.google.com/docs/auth/web/auth-state-persistence
          browserLocalPersistence, browserSessionPersistence, inMemoryPersistence
      */
      await setPersistence(this.auth, browserLocalPersistence);
      const input = credentials.loginEmail.trim();
      if (isLoginIdInput(input)) {
        await this.signInWithLoginId(normalizeLoginIdInput(input), credentials.loginPassword);
      } else {
        await signInWithEmailAndPassword(this.auth, input, credentials.loginPassword);
      }
      await this.refuseLoginOfOtherTenant();
      void this.activityService.logAuth('login', `${credentials.loginEmail}: SUCCESS`);
      await this.alertService.showToast(this.i18n.login_conf());
      await navigateByUrl(this.router, rootUrl);
      void this.offerPasskey();
    } catch (ex) {
      const reason = toLoginFailure(ex);
      void this.activityService.logAuth('login', `${credentials.loginEmail}: ERROR (${reason}): ${ex}`);
      console.error('AuthService.login: error: ', ex);
      await this.alertService.showToast(this.loginErrorMessage(reason));
      await navigateByUrl(this.router, loginUrl);
    }
  }

  /**
   * The message a failed sign-in shows. Each reason names what actually happened and what to
   * do next; only an unrecognised failure falls back to the generic sentence.
   */
  private loginErrorMessage(reason: LoginFailure): string {
    switch (reason) {
      case 'wrongCredentials': return this.i18n.login_wrongCredentials();
      case 'invalidEmail':     return this.i18n.login_invalidEmail();
      case 'disabled':         return this.i18n.login_disabled();
      case 'tooManyAttempts':  return this.i18n.login_tooManyAttempts();
      case 'network':          return this.i18n.login_network();
      case 'wrongTenant':      return this.i18n.login_wrongTenant();
      // the same text as an unknown failure: a place that is not allowed is never named (spec 1.228)
      case 'blocked':
      default:                 return this.i18n.login_error();
    }
  }

  /**
   * Firebase Auth accepts a login in every app of the project, also one whose `users/{uid}` belongs to another
   * tenant (an email address the person also uses in another club). The rules then deny every read of this
   * tenant to it, and the app runs empty (2026-12-22: an scs login in the bkg app). Such a login is signed out
   * again before it lands anywhere. The Benutzername, passkey and handoff logins are tenant-checked on the
   * server already; the check is cheap, so it runs for both password paths. A doc that cannot be read (offline)
   * lets the login pass: AppStore checks the loaded user once more.
   */
  private async refuseLoginOfOtherTenant(): Promise<void> {
    const uid = this.auth.currentUser?.uid;
    if (!uid) return;
    let user: Pick<UserModel, 'tenants'> | undefined;
    try {
      const snap = await getDoc(doc(this.firestore, UserCollection, uid));
      if (!snap.exists()) return;
      user = snap.data() as Pick<UserModel, 'tenants'>;
    } catch (ex) {
      warn(`AuthService.refuseLoginOfOtherTenant: users/${uid} not readable, AppStore checks again: ${ex}`);
      return;
    }
    if (isUserOfTenant(user, this.env.tenantId)) return;
    await signOut(this.auth).catch(() => undefined);
    throw Object.assign(new Error(`users/${uid} belongs to [${user?.tenants ?? ''}], not ${this.env.tenantId}`), { code: WRONG_TENANT_LOGIN });
  }

  /** Benutzername login (spec 1.71 §5.1): the server checks the password and hands back a custom token. */
  private async signInWithLoginId(loginId: string, password: string): Promise<void> {
    const fn = httpsCallable<{ tenantId: string; loginId: string; password: string }, { token: string }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'loginWithLoginId');
    const { data } = await fn({ tenantId: this.env.tenantId, loginId, password });
    await signInWithCustomToken(this.auth, data.token);
  }

  /**
   * Sign in with a passkey. Same persistence, toast, audit entry and navigation as login().
   * A cancelled ceremony is silent; every other failure shows one generic sentence.
   */
  public async loginWithPasskey(rootUrl: string, loginUrl: string): Promise<void> {
    await this.completePasskeyLogin(undefined, false, rootUrl, loginUrl);
  }

  /**
   * The same sign-in as a conditional request (spec 1.120 phase 3): it waits until the user picks a
   * passkey from the login field's autofill and resolves without doing anything when the page
   * aborts it. If the options cannot be fetched (offline), autofill just stays without passkeys.
   */
  public async loginWithPasskeyAutofill(rootUrl: string, loginUrl: string): Promise<void> {
    let prepared: PreparedLogin;
    try {
      prepared = await this.passkeyService.prepareLogin();
    } catch (ex) {
      console.warn('AuthService.loginWithPasskeyAutofill: no options', ex);
      return;
    }
    await this.completePasskeyLogin(prepared, true, rootUrl, loginUrl);
  }

  private async completePasskeyLogin(prepared: PreparedLogin | undefined, autofill: boolean, rootUrl: string, loginUrl: string): Promise<void> {
    try {
      await setPersistence(this.auth, browserLocalPersistence);
      const token = await this.passkeyService.getLoginToken(prepared, autofill);
      await signInWithCustomToken(this.auth, token);
      void this.activityService.logAuth('login', `passkey${autofill ? ' (autofill)' : ''}: SUCCESS`);
      await this.alertService.showToast(this.i18n.login_conf());
      await navigateByUrl(this.router, rootUrl);
    } catch (ex) {
      const kind = passkeyErrorKind(ex);
      // An autofill request that never got as far as the server is the page restarting or leaving
      // it (abort) or the browser refusing to attach it — not a sign-in attempt the user made.
      if (autofill && !isServerError(ex)) {
        if (kind !== 'cancelled') console.warn('AuthService.loginWithPasskeyAutofill: ', ex);
        return;
      }
      void this.activityService.logAuth('login', `passkey: ERROR (${kind})`);
      if (kind === 'cancelled') return;
      console.error('AuthService.loginWithPasskey: error: ', ex);
      await this.alertService.showToast(this.i18n.passkey_login_error());
      await navigateByUrl(this.router, loginUrl);
    }
  }

  /**
   * After a password sign-in (spec 1.120 D5): offer once per device to set up a passkey, when the
   * device can create one and the user has none for this app yet. The options are fetched before
   * the alert so the tap on «Einrichten» starts the OS dialog directly (Safari wants the WebAuthn
   * call close to the tap). Best effort — any failure ends the offer silently.
   */
  private async offerPasskey(): Promise<void> {
    try {
      if (readLocal(PASSKEY_OFFERED_KEY)) return;
      const uid = this.auth.currentUser?.uid;
      if (!uid || !(await this.passkeyService.canRegister())) return;
      if ((await this.passkeyService.list(uid, true)).length > 0) return;
      const prepared = await this.passkeyService.prepareRegistration();
      writeLocal(PASSKEY_OFFERED_KEY, new Date().toISOString());
      const setup = await confirm(this.alertController, this.i18n.passkey_prompt_message(),
        this.i18n.passkey_prompt_setup(), this.i18n.passkey_prompt_later(), true);
      if (!setup) return;
      await this.passkeyService.register(prepared);
      await this.alertService.showToast(this.i18n.passkey_added());
    } catch (ex) {
      if (passkeyErrorKind(ex) === 'cancelled') return;
      console.warn('AuthService.offerPasskey: ', ex);
    }
  }

  /**
   * Sign in through a handoff code from another tenant's app switcher (2026-12-18): the server trades
   * it for a custom token of the person's own login here. Returns whether a login is active afterwards.
   * Never toasts on failure: the caller then shows the normal login page, which is all the user needs.
   */
  public async loginWithHandoff(code: string): Promise<boolean> {
    // A session here is never replaced: the same login needs nothing, and a different one may be
    // someone else on this device — or a link crafted with the sender's own code (login CSRF).
    await this.auth.authStateReady();
    if (this.auth.currentUser) return true;
    try {
      const fn = httpsCallable<{ code: string; tenantId: string }, { token: string; uid: string }>(
        getFunctions(activeFirebaseApp(), 'europe-west6'), 'redeemTenantHandoff');
      const { data } = await fn({ code, tenantId: this.env.tenantId });
      await setPersistence(this.auth, browserLocalPersistence);
      await signInWithCustomToken(this.auth, data.token);
      void this.activityService.logAuth('login', 'handoff: SUCCESS');
      return true;
    } catch (ex) {
      console.warn('AuthService.loginWithHandoff: ', ex);
      void this.activityService.logAuth('login', `handoff: ERROR (${toLoginFailure(ex)})`);
      return false;
    }
  }

  public async loginWithToken(token: string, url: string): Promise<void> {
    try {
      await signInWithCustomToken(this.auth, token);
      await this.alertService.showToast(this.i18n.login_conf());
      void this.activityService.logAuth('login', 'LoginWithToken: SUCCESS');
      await navigateByUrl(this.router, url);
    } catch (ex) {
      const reason = toLoginFailure(ex);
      void this.activityService.logAuth('login', `LoginWithToken: ERROR (${reason}): ${ex}`);
      console.error('AuthService.loginWithToken: error: ', ex);
      await this.alertService.showToast(this.loginErrorMessage(reason));
      await navigateByUrl(this.router, url);
    }
  }

  /**
   * Send a password link to an address, so the user can set a password without knowing the old one.
   *
   * Returns whether the REQUEST went through — not whether a mail was delivered. The callable
   * answers the same way for an address with an account and one without (anti-enumeration, M-3),
   * so no caller can learn more than this, and none should phrase its UI as if it could.
   *
   * Neither toasts nor navigates any more: the caller owns what the user sees next, because the
   * old behaviour (toast, then back to the empty login form) left no trace on screen that a mail
   * was coming at all.
   */
  public async resetPassword(loginEmailOrId: string): Promise<boolean> {
    try {
      if (!loginEmailOrId || loginEmailOrId.length === 0) die('AuthService.resetPassword: loginEmail is mandatory.');
      const fn = httpsCallable(getFunctions(activeFirebaseApp(), 'europe-west6'), 'sendEmail');
      const input = loginEmailOrId.trim();
      // Benutzername (spec 1.71 §5.2): the client never resolves it to an address — the server
      // looks up the account and mails the person's favourite email, so `to` is empty here.
      await (isLoginIdInput(input)
        ? fn({ to: [], loginId: normalizeLoginIdInput(input), appId: this.env.appId, tenantId: this.env.tenantId, provider: 'mailtrap_api', template: 'password_reset' })
        : fn({ to: [input], appId: this.env.appId, provider: 'mailtrap_api', template: 'password_reset' }));
      void this.activityService.logAuth('pwdreset', `${loginEmailOrId}: SUCCESS`);
      return true;
    } catch (ex) {
      void this.activityService.logAuth('pwdreset', `${loginEmailOrId}: ERROR: ${ex}`);
      console.error('AuthService.resetPassword: error: ', ex);
      await this.alertService.showToast(this.i18n.pwdreset_error());
      return false;
    }
  }

  /**
   * Sign in straight after a password was set, without sending the user back to the login form.
   *
   * At that moment both halves of the credential are in hand — confirmPasswordReset() returned
   * the verified address and the user just chose the password — so asking them to type both again
   * is a step that exists for no reason. Best-effort by design: if this fails the caller still
   * navigates to the login page, which is exactly where the old flow ended anyway.
   *
   * The reset link works in every app of the project, so the login can belong to another tenant: it is
   * refused as in login(), and the user is told why (KRING-14).
   */
  public async signInAfterPasswordSet(loginEmail: string, password: string): Promise<boolean> {
    try {
      await setPersistence(this.auth, browserLocalPersistence);
      await signInWithEmailAndPassword(this.auth, loginEmail, password);
      await this.refuseLoginOfOtherTenant();
      void this.activityService.logAuth('login', `${loginEmail}: SUCCESS (after password set)`);
      return true;
    } catch (ex) {
      void this.activityService.logAuth('login', `${loginEmail}: ERROR (after password set): ${ex}`);
      console.error('AuthService.signInAfterPasswordSet: error: ', ex);
      const reason = toLoginFailure(ex);
      if (reason === 'wrongTenant') await this.alertService.showToast(this.loginErrorMessage(reason));
      return false;
    }
  }

  /**
   * Verify a password reset code and confirm the new password.
   * Called from the custom confirm-password-reset page at /auth/confirm.
   * @param oobCode the out-of-band code from the reset link URL query params
   * @param newPassword the new password chosen by the user
   * @returns the email address on success, or the reason the attempt failed. The reason is
   * what lets the page say something actionable ("link already used" vs. "password too
   * short") instead of one generic sentence for every failure (SCS-A8).
   */
  /**
   * Check a reset link WITHOUT consuming it, and report the address it belongs to.
   *
   * Called when the set-password page loads. Previously the link was only validated on submit,
   * so an expired or already-used link was reported after the user had chosen and typed a
   * password — the one moment where the answer is most annoying and least actionable. Verifying
   * up front also yields the address, which the page needs as the account field so the browser's
   * password manager can attach the new password to something.
   *
   * verifyPasswordResetCode does not spend the code; confirmPasswordReset still does.
   */
  public async verifyResetCode(oobCode: string): Promise<{ email: string } | PwdResetFailure> {
    try {
      const email = await verifyPasswordResetCode(this.auth, oobCode);
      return { email };
    } catch (ex) {
      const reason = toPwdResetFailure(ex);
      console.error('AuthService.verifyResetCode: error: ', ex);
      return reason;
    }
  }

  public async confirmPasswordReset(oobCode: string, newPassword: string): Promise<PwdResetResult> {
    let email = '';
    try {
      email = await verifyPasswordResetCode(this.auth, oobCode);
      await confirmPasswordReset(this.auth, oobCode, newPassword);
      void this.activityService.logAuth('pwdresetConf', `${email}: SUCCESS`);
      return { ok: true, email };
    } catch (ex) {
      const reason = toPwdResetFailure(ex);
      void this.activityService.logAuth('pwdresetConf', `${email || 'unknown'}: ERROR (${reason}): ${ex}`);
      console.error('AuthService.confirmPasswordReset: error: ', ex);
      return { ok: false, reason };
    }
  }

  public async logout(currentUser: UserModel | undefined): Promise<boolean> {
    const msg = currentUser ? currentUser.okey + ': ' + currentUser.firstName + ' ' + currentUser.lastName : 'undefined';
    const result = await this.alertService.confirm(this.i18n.logout_confirm(), true);
    if (result === true) {
      try {
        // Write the audit entry BEFORE signOut, and await it. Afterwards request.auth is
        // null, so the activities rule can only fall through to its anonymous-create
        // branch — which requires an empty author.key, while log() stamps the real user.
        // The write was therefore always denied and the logout never reached the audit
        // trail. If signOut() below fails the caller is still authenticated, so the
        // catch-path write is permitted too.
        // Bounded wait: a Firestore write resolves only on server acknowledgement, so offline
        // the await never settled and logout hung with the user still signed in. Online the
        // ack arrives well within the bound; offline the queued entry is lost (it would be
        // sent after signOut and denied) — an accepted gap in the audit trail.
        // Remove this device's push token and Matrix pusher while still authenticated
        // (rules on fcmTokens, App Check on the callable). disablePush never throws but is
        // not time-bounded offline, so both steps share ONE bound.
        await Promise.race([
          Promise.allSettled([
            this.activityService.log('auth', 'logout', currentUser, `${msg}: SUCCESS`),
            currentUser ? this.fcmService.disablePush(currentUser.okey) : Promise.resolve(),
          ]),
          new Promise<void>(resolve => setTimeout(resolve, LOGOUT_AUDIT_TIMEOUT_MS)),
        ]);
        // The offline folder copies are keyed by the Firebase Auth uid; read it before signOut clears it.
        const uid = this.auth.currentUser?.uid;
        await signOut(this.auth);
        // The offline copy of users/{uid} must not outlive the session on a shared device.
        clearOfflineSnapshots('user.');
        // The user's offline folder copies go too (spec 1.237 §8). Bounded and never failing: it must not block logout.
        if (uid) {
          await Promise.race([
            clearOfflineAreasOfUser(uid).catch(() => undefined),
            new Promise<void>(resolve => setTimeout(resolve, LOGOUT_AUDIT_TIMEOUT_MS)),
          ]);
        }
        // Exported files with personal data as well; not awaited, it never fails.
        void clearSharedFiles();
        await this.clearMatrixCredentials();
        await this.alertService.showToast(this.i18n.logout_conf());
        return true;
      } catch (ex) {
        void this.activityService.log('auth', 'logout', currentUser, `${msg}: ERROR: ${ex}`);
        console.error('AuthService.logout: error: ', ex);
        await this.alertService.showToast(this.i18n.logout_error());
      }
    }
    return false;
  }

  /**
   * Leaves the session after the login was deleted («Konto löschen», spec 1.179 §9.1): no confirmation, no audit
   * entry (the server logged the deletion) and no push removal (the server did it). Never throws.
   */
  public async signOutAfterAccountDeletion(): Promise<void> {
    await signOut(this.auth).catch((ex) => console.warn('AuthService.signOutAfterAccountDeletion: signOut failed:', ex));
    clearOfflineSnapshots('user.');
    void clearSharedFiles();
    await this.clearMatrixCredentials().catch(() => undefined);
  }

  /**
   * Invalidate the server-side Matrix session and clear Matrix chat credentials from
   * localStorage on logout (M-2).
   *
   * Without this, the Matrix access token survives Firebase signOut, letting the next
   * user on a shared device resume the chat session (and exposing the token to any XSS).
   * Done here — rather than via MatrixChatService — to avoid an auth-data-access →
   * chat-data-access dependency; the server logout is a raw HTTP call for the same reason.
   *
   * SEC-4: on a deliberate logout the access token is still valid, so we POST to the
   * Matrix `/logout` endpoint first to revoke it server-side. Otherwise every re-auth
   * mints a fresh token and the old ones accumulate as valid sessions on Synapse. This
   * is best-effort: a network failure (or an already-dead token) must not block logout,
   * so the localStorage purge always runs. Keep the key list in sync with
   * MatrixChatService.clearStoredCredentials(). `matrix_login_token` is obsolete
   * (OIDC bridge removed, C-3) but cleared defensively for older sessions.
   */
  private async clearMatrixCredentials(): Promise<void> {
    if (typeof localStorage === 'undefined') return;
    const accessToken = localStorage.getItem('matrix_access_token');
    let homeserver = localStorage.getItem('matrix_homeserver') || '';
    if (homeserver && !homeserver.startsWith('https://')) homeserver = 'https://' + homeserver;
    if (accessToken && homeserver) {
      try {
        await fetch(`${homeserver}/_matrix/client/v3/logout`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: '{}',
        });
      } catch (ex) {
        // Best-effort: token already expired, offline, etc. Proceed to clear regardless.
        console.warn('AuthService.clearMatrixCredentials: server-side Matrix logout failed', ex);
      }
    }
    [
      'matrix_access_token', 'matrix_user_id', 'matrix_device_id', 'matrix_homeserver',
      'matrix_token_expires_at', 'matrix_avatar_firebase_url', 'matrix_avatar_mxc_url',
      'matrix_login_token',
    ].forEach(key => localStorage.removeItem(key));
  }

  /*-------------------------- helpers --------------------------------*/
  /**
   * Retrieve the uid of the user with the given login email.
   * This will fail if the user does not exist or the password is wrong.
   * @param loginEmail
   * @param password
   * @returns
   */
  public async getFirebaseUid(credentials: AuthCredentials): Promise<string | undefined> {
    if (!credentials.loginEmail || credentials.loginEmail.length === 0 || !credentials.loginPassword || !credentials.loginPassword) return undefined;
    try {
      const _fbCredentials = await signInWithEmailAndPassword(this.auth, credentials.loginEmail, credentials.loginPassword);
      return _fbCredentials.user.uid;
    } catch (ex) {
      warn(`AuthService.getFirebaseUid: error: ${ex}`);
      return undefined;
    }
  }
}

/** A Cloud Functions or Firebase Auth error: the ceremony itself succeeded and the sign-in failed after it. */
function isServerError(ex: unknown): boolean {
  const code = (ex as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (code.startsWith('functions/') || code.startsWith('auth/'));
}

/** localStorage can throw (private mode, blocked site data): treat that as "nothing stored". */
function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* not remembered: the offer may come again, which is harmless */
  }
}
