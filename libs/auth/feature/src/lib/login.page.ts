import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { IonButton, IonCol, IonContent, IonGrid, IonLabel, IonRow, IonSpinner, ViewDidEnter, ViewWillLeave } from '@ionic/angular';

import { AuthCredentials } from '@okr/shared-models';
import { ENV } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { Header, ImgDirective, LegalLinks } from '@okr/shared-ui';
import { navigateByUrl } from '@okr/shared-util-angular';
import { getConfigImageUrl, getImgixUrlWithAutoParams, getSafeReturnUrl } from '@okr/shared-util-core';

import { AuthService, PasskeyService } from '@okr/auth-data-access';
import { LoginForm, PwdResetSent } from '@okr/auth-ui';
import { emailValidations, TERMS_I18N_KEYS } from '@okr/auth-util';

import { AuthStore } from './auth.store';

/**
 * A conditional (autofill) request holds a challenge that the server forgets after 5 minutes;
 * renew it a little earlier so a passkey picked from the autofill is never a stale one.
 */
const AUTOFILL_RENEW_MS = 4 * 60 * 1000;
/** Stop renewing after this many rounds (~1 h) — a login page left open overnight costs nothing. */
const AUTOFILL_MAX_ROUNDS = 15;

/** Where a login without a deep link goes: '/' lets rootUrlGuard choose the user's start page or the tenant's rootUrl. */
const START_URL = '/';

@Component({
  selector: 'okr-login-page',
  standalone: true,
  providers: [AuthStore],
  imports: [
    ImgDirective, Header, LegalLinks, LoginForm, PwdResetSent,
    IonContent, IonLabel, IonGrid, IonRow, IonCol, IonButton, IonSpinner
  ],
  styles: `
  .background-image { filter: blur(8px); -webkit-filter: blur(8px); position: absolute; top: 0; left: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0.7; z-index: 1;}
  .title { text-align: center; font-size: 2rem; padding: 20px; }
  .app-title { margin: 0 0 4px; font-size: 1.5rem; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
  .app-subtitle { margin: 0 0 16px; font-size: 1rem; line-height: 1.4; overflow-wrap: anywhere; }
  .logo { max-width: 150px; text-align: center; display: block; margin-left: auto; margin-right: auto; width: 50%; z-index: 10; padding: 20px; }
  .button-container { margin: 20px; }
  /*
    The screens sit on a blurred, 70%-opaque photo. Without a ground of their own the labels,
    helper texts and the clear/outline buttons were drawn straight onto that photo and their
    contrast depended on whichever part of the tenant's banner happened to be underneath.
    A translucent panel keeps the photo visible but gives every text a defined background.
    --ion-background-color-rgb follows the light/dark theme; the shadow separates the panel
    from the image at the edges.
  */
  .login-form {
    background: rgba(var(--ion-background-color-rgb, 255, 255, 255), 0.88);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    color: var(--ion-text-color);
    border-radius: 16px;
    padding: 4px 12px 12px;
    box-shadow: 0 10px 30px rgb(0 0 0 / 30%);
  }
  .reset-button { --color: var(--ion-color-primary); font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
  .reset-button ion-spinner { margin-inline-end: 8px; }
  @media (width <= 600px) {
     .login-form { width: 100%; text-align: center; z-index: 5; }
     .login-container {  display: flex; height: 100%; padding: 10px; }
   }
   @media (width > 600px) {
     .login-form { max-width: 600px; width: 90%; text-align: center; z-index: 5; }
     .login-container {  display: flex; align-items: center; justify-content: center; height: 100%; padding: 20px; margin: 20px; }
   }
  `,
  template: `
    <okr-header [i18n]="{ title: store.i18n.title() }" [showCloseButton]="false" />
    <ion-content>
      <div class="login-container">
        @if (backgroundImageUrl(); as imageUrl) {
          <img class="background-image" [src]="imageUrl" [alt]="store.i18n.background_alt()" />
        }
        <div class="login-form">
          <img okrImg eager class="logo" [src]="logoUrl()" alt="logo" (click)="gotoHome()" />
          @if (linkSent()) {
            <!--
              The mail state replaces the form in place. It used to be a toast on top of this same
              form: by the time the user looked up from their inbox the only thing on screen was
              the login form again, saying nothing about the link that was on its way.
            -->
            <okr-pwdreset-sent
              [i18n]="store.i18n"
              [email]="currentCredentials().loginEmail"
              [resent]="linkResent()"
              [sending]="isSending()"
              (resend)="sendPasswordLink(true)"
              (useOther)="backToForm()"
            />
          } @else {
            @if (appTitle(); as title) {
              <h1 class="app-title">{{ title }}</h1>
            }
            @if (appSubtitle(); as subtitle) {
              <p class="app-subtitle">{{ subtitle }}</p>
            }
            <ion-label class="title"><strong>{{ store.i18n.title() }}</strong></ion-label>
            <okr-login-form context="login"
              [(vm)]="currentCredentials" (validChange)="onValidChange($event)"
              [i18n]="store.i18n"
            />
            <div class="button-container">
              <ion-grid>
                <ion-row>
                  <ion-col>
                    <ion-button #loginButton [disabled]="!formIsValid() || loginRunning()" (click)="login()">{{ store.i18n.title() }}</ion-button>
                  </ion-col>
                </ion-row>
                <ion-row>
                  <ion-col>
                    <!--
                      Needs the address, nothing else: enabled as soon as the email field is valid.

                      Sending runs through a Cloud Function and regularly takes a few seconds. The
                      button used to be merely disabled for that time, which on a phone is next to
                      invisible: the screen looked exactly as before the tap, so people tapped
                      again. Spinner plus a label that names what is happening.
                    -->
                    <ion-button class="reset-button" fill="clear" color="primary"
                      [disabled]="!emailIsValid() || isSending()"
                      (click)="sendPasswordLink(false)">
                      @if (isSending()) {
                        <ion-spinner name="dots" slot="start" aria-hidden="true" />
                        {{ store.i18n.pwdreset_sending() }}
                      } @else {
                        {{ store.i18n.pwdreset_cta() }}
                      }
                    </ion-button>
                  </ion-col>
                </ion-row>
                @if (passkeyAvailable()) {
                  <ion-row>
                    <ion-col>
                      <ion-button fill="outline" [disabled]="passkeyRunning()" (click)="loginWithPasskey()">{{ store.i18n.passkey_login() }}</ion-button>
                    </ion-col>
                  </ion-row>
                }
              </ion-grid>
            </div>
          }
          @if (isPortal) {
            <okr-legal-links [i18n]="{ privacy: legalI18n.legal_privacy(), terms: legalI18n.legal_terms(), imprint: legalI18n.legal_imprint() }" />
          }
        </div>
      </div>
    </ion-content>
  `,
})
export class LoginPage implements ViewDidEnter, ViewWillLeave {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly authService = inject(AuthService);
  protected readonly store = inject(AuthStore);
  private readonly passkeyService = inject(PasskeyService);
  /** Legal links on the portal's login (the Kring platform terms apply there). */
  protected readonly isPortal = inject(ENV).tenantMode === 'runtime';
  protected readonly legalI18n = inject(I18nService).translateAll(TERMS_I18N_KEYS);

  /** Read once: device support does not change while the page is open (async: native asks the plugin). */
  protected readonly passkeyAvailable = signal(false);
  protected readonly passkeyRunning = signal(false);
  /** A password sign-in is under way: a second tap must not start another one (KRING-14). */
  protected readonly loginRunning = signal(false);

  /** Autofill (spec 1.120 phase 3): whether this browser offers passkeys in the login field. */
  private autofillSupported: Promise<boolean> | undefined;
  private autofillTimer: ReturnType<typeof setTimeout> | undefined;
  private autofillRounds = 0;
  private onPage = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopAutofill());
    void this.passkeyService.canSignIn().then((ok) => this.passkeyAvailable.set(ok));
  }

  public ionViewDidEnter(): void {
    this.onPage = true;
    this.autofillRounds = 0;
    void this.startAutofill();
  }

  public ionViewWillLeave(): void {
    this.onPage = false;
    this.stopAutofill();
  }

  // computed
  public logoUrl = computed(() => `${this.store.imgixBaseUrl()}/${getImgixUrlWithAutoParams(this.store.config().logoUrl)}`);
  /** '' when the tenant has no image of the sign-in page: none is shown then. */
  public backgroundImageUrl = computed(() => getConfigImageUrl(this.store.imgixBaseUrl(), this.store.config().welcomeBannerUrl));

  /** The tenant's own title and subtitle; '' until app-config has settled, so nothing shows before it is known. */
  protected readonly appTitle = computed(() => this.configText('appTitle'));
  protected readonly appSubtitle = computed(() => this.configText('appSubtitle'));

  // signals
  protected formIsValid = signal(false);
  public currentCredentials = signal<AuthCredentials>({
    loginEmail: '',
    loginPassword: '',
  });
  /** Whether the page currently shows the "check your mailbox" state instead of the form. */
  protected linkSent = signal(false);
  protected linkResent = signal(false);
  protected isSending = signal(false);

  /**
   * Only the address matters for sending a link, so this is computed separately from
   * formIsValid (which also wants a password). Without it the call to action would stay
   * disabled for exactly the users who need it — the ones with no password to type.
   */
  protected emailIsValid = computed(() => emailValidations(this.currentCredentials()).isValid());

  // methods
  /**
   * Send the link and stay on this page. `resent` only changes the wording of the confirmation,
   * so a second tap gives visible feedback instead of looking like nothing happened.
   */
  protected async sendPasswordLink(resent: boolean): Promise<void> {
    if (!this.emailIsValid() || this.isSending()) return;
    this.isSending.set(true);
    const ok = await this.store.resetPassword(this.currentCredentials().loginEmail);
    this.isSending.set(false);
    if (!ok) return;   // the service already reported the failure; keep the form so it can be retried
    this.linkResent.set(resent);
    this.linkSent.set(true);
  }

  /** Back to the form with the address still in the field, so a typo is a correction, not a retype. */
  protected backToForm(): void {
    this.linkSent.set(false);
    this.linkResent.set(false);
  }

  /**
   * Login a returning user with already existing credentials.
   */
  public async login(): Promise<void> {
    if (this.loginRunning()) return;
    const returnUrl = getSafeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));
    // On success resume where the user was headed; on failure come back to a login
    // page that still remembers it, so a mistyped password does not cost the deep link.
    this.loginRunning.set(true);
    try {
      await this.authService.login(
        this.currentCredentials(),
        returnUrl ?? START_URL,
        this.retryUrl(returnUrl),
      );
    } finally {
      this.loginRunning.set(false);
    }
  }

  /**
   * Sign in with a passkey; AuthService handles cancel, errors and navigation. Starting the
   * ceremony aborts a pending autofill request, so that one is started again afterwards.
   */
  protected async loginWithPasskey(): Promise<void> {
    if (this.passkeyRunning()) return;
    const returnUrl = getSafeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));
    this.passkeyRunning.set(true);
    this.stopAutofill();
    try {
      await this.authService.loginWithPasskey(
        returnUrl ?? START_URL,
        this.retryUrl(returnUrl),
      );
    } finally {
      this.passkeyRunning.set(false);
      void this.startAutofill();
    }
  }

  /**
   * Starts a conditional request that offers this app's passkeys in the login field's autofill
   * (`autocomplete="username webauthn"`). It shows nothing by itself; the user picking a passkey
   * signs them in exactly like the button. Renewed before its challenge expires.
   */
  private async startAutofill(): Promise<void> {
    this.autofillSupported ??= this.passkeyService.canAutofill();
    if (!this.onPage || this.passkeyRunning() || !(await this.autofillSupported)) return;
    // the "link sent" state has no login field for the browser to attach the autofill to
    if (!this.onPage || this.passkeyRunning() || this.linkSent() || this.autofillRounds >= AUTOFILL_MAX_ROUNDS) return;
    this.autofillRounds++;
    clearTimeout(this.autofillTimer);
    this.autofillTimer = setTimeout(() => void this.startAutofill(), AUTOFILL_RENEW_MS);
    const returnUrl = getSafeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));
    // a new ceremony aborts the previous one (WebAuthnAbortService), so no explicit cancel here
    await this.authService.loginWithPasskeyAutofill(
      returnUrl ?? START_URL,
      this.retryUrl(returnUrl),
    );
  }

  private stopAutofill(): void {
    clearTimeout(this.autofillTimer);
    this.autofillTimer = undefined;
    if (this.autofillSupported) this.passkeyService.cancelCeremony();
  }

  /** The login URL to return to after a failed attempt, carrying the returnUrl along. */
  private retryUrl(returnUrl: string | null): string {
    const loginUrl = this.store.config().loginUrl;
    return returnUrl ? `${loginUrl}?returnUrl=${encodeURIComponent(returnUrl)}` : loginUrl;
  }

  private configText(field: 'appTitle' | 'appSubtitle'): string {
    if (!this.store.appStore.isAppConfigSettled()) return '';
    return String(this.store.config()[field] ?? '').trim();
  }

  public async gotoHome(): Promise<void> {
    await navigateByUrl(this.router, this.store.config().rootUrl);
  }

  protected onValidChange(isValid: boolean): void {
    this.formIsValid.set(isValid);
  }
}
