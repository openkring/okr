import { Injectable, inject } from '@angular/core';
import { signInWithCustomToken, signOut } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { AUTH, activeFirebaseApp } from '@okr/shared-config';
import { toStepUpFailure, uidOfCustomToken } from '@okr/auth-util';

import { PasskeyService, PreparedLogin } from './passkey.service';

/** A prepared challenge lives 5 minutes on the server; stop using it a little earlier. */
const PREPARED_MAX_AGE_MS = 240_000;
/** While the dialog is open, new options are fetched after this time ... */
const REFRESH_MS = 200_000;
/** ... and after a failed refresh again this much later. */
const REFRESH_RETRY_MS = 15_000;

/**
 * Step-up (spec 1.228, Plan F): the signed-in person confirms with password or passkey. The server answers with a
 * custom token of the same login; signing in with it makes the session fresh for 5 minutes.
 *
 * It is no new sign-in for the app: no toast, navigation, login activity or change of persistence. Firebase reports
 * the same uid to onIdTokenChanged only, not to onAuthStateChanged, so AppStore and the session do not react.
 */
@Injectable({ providedIn: 'root' })
export class StepUpService {
  private readonly auth = inject(AUTH);
  private readonly passkeyService = inject(PasskeyService);
  /** Passkey options fetched ahead of the tap; each challenge works for one attempt. */
  private prepared: { uid: string; at: number; options: PreparedLogin } | undefined;
  /** The fetch under way, shared by all who need options. */
  private fetching: { uid: string; options: Promise<PreparedLogin> } | undefined;
  /** From hasPasskey() to close(): the dialog is open, so the options are kept fresh. */
  private isOpen = false;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;

  /** Without an email the account has no password the server could check. */
  public hasEmail(): boolean {
    return !!this.auth.currentUser?.email;
  }

  /**
   * Whether the person can confirm with a passkey of this app on this device. Fetches the options too, so that
   * withPasskey() opens the prompt directly on the tap (Safari), and keeps them fresh until close().
   * Rejects when the server cannot be asked.
   */
  public async hasPasskey(): Promise<boolean> {
    const uid = this.auth.currentUser?.uid;
    this.isOpen = true;
    if (!uid || !(await this.passkeyService.canSignIn())) return false;
    try {
      await this.passkeyOptions(uid);
      return true;
    } catch (error) {
      const failure = toStepUpFailure(error);
      if (failure === 'noPasskey' || failure === 'notSelf') return false;
      throw error;
    }
  }

  public async withPassword(password: string): Promise<void> {
    const uid = this.requireUid();
    const fn = httpsCallable<{ password: string }, { token: string }>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'stepUp');
    const { data } = await fn({ password });
    await this.renewSession(uid, data.token);
  }

  public async withPasskey(): Promise<void> {
    const uid = this.requireUid();
    const options = await this.passkeyOptions(uid);
    let token: string;
    try {
      token = await this.passkeyService.getStepUpToken(options);
    } catch (error) {
      // a cancelled prompt never reached the server: its challenge is still good
      if (toStepUpFailure(error) !== 'cancelled') {
        this.discard(options);
        void this.passkeyOptions(uid).catch(() => undefined); // for the next tap
      }
      throw error;
    }
    this.discard(options);
    await this.renewSession(uid, token);
  }

  /** The dialog is left: stops the refresh and closes an open passkey prompt. */
  public close(): void {
    this.isOpen = false;
    clearTimeout(this.refreshTimer);
    this.passkeyService.cancelCeremony();
  }

  private requireUid(): string {
    const uid = this.auth.currentUser?.uid;
    if (!uid) throw new Error('StepUpService: nobody is signed in');
    return uid;
  }

  private async passkeyOptions(uid: string): Promise<PreparedLogin> {
    const kept = this.prepared;
    if (kept && kept.uid === uid && Date.now() - kept.at < PREPARED_MAX_AGE_MS) return kept.options;
    return this.fetchOptions(uid);
  }

  private fetchOptions(uid: string): Promise<PreparedLogin> {
    if (this.fetching?.uid === uid) return this.fetching.options;
    const options = this.passkeyService.prepareStepUp().then((fetched) => {
      this.prepared = { uid, at: Date.now(), options: fetched };
      this.scheduleRefresh(uid, REFRESH_MS);
      return fetched;
    }).finally(() => {
      if (this.fetching?.options === options) this.fetching = undefined;
    });
    this.fetching = { uid, options };
    return options;
  }

  /** A challenge works for one attempt. A newer one, fetched while the prompt was open, stays. */
  private discard(used: PreparedLogin): void {
    if (this.prepared?.options === used) this.prepared = undefined;
  }

  private scheduleRefresh(uid: string, delay: number): void {
    clearTimeout(this.refreshTimer);
    if (!this.isOpen) return;
    this.refreshTimer = setTimeout(() => {
      this.fetchOptions(uid).catch(() => this.scheduleRefresh(uid, REFRESH_RETRY_MS));
    }, delay);
  }

  /** Signs in with the token, but only as the person who is signed in already. */
  private async renewSession(uid: string, token: string): Promise<void> {
    if (uidOfCustomToken(token) !== uid || this.auth.currentUser?.uid !== uid) {
      throw new Error('StepUpService: the confirmation belongs to another user');
    }
    const { user } = await signInWithCustomToken(this.auth, token);
    if (user.uid !== uid) {
      await signOut(this.auth); // never go on as somebody else
      throw new Error('StepUpService: another user was signed in');
    }
    await user.getIdToken(true);
  }
}
