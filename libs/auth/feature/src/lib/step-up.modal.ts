import { Component, ElementRef, OnDestroy, computed, inject, signal } from '@angular/core';
import { IonButton, IonContent, IonNote, IonSpinner } from '@ionic/angular';

import { StepUpService } from '@okr/auth-data-access';
import { StepUpForm } from '@okr/auth-ui';
import { AUTH_I18N_KEYS, AuthI18n, StepUpCredentials, toStepUpFailure } from '@okr/auth-util';
import { I18nService } from '@okr/shared-i18n';
import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

/** How long the dialog waits for the passkey check before it offers the password alone. */
const PASSKEY_CHECK_MS = 3000;

/**
 * «Bitte bestätige, dass du es bist» (spec 1.228, Plan F): password or passkey before a sensitive action.
 * Opened by StepUpRunner only. Role `confirm` = confirmed; every other way out (close icon, backdrop, hardware back)
 * is a cancel. No edit dialog, so no change-confirmation (MODAL_ALLOWLIST in scripts/check-forms.mjs).
 */
@Component({
  selector: 'okr-step-up-modal',
  standalone: true,
  imports: [Header, StepUpForm, IonButton, IonContent, IonNote, IonSpinner],
  styles: [`
    p { margin-top: 0; }
    .center { display: block; margin: 16px auto; }
    .message { display: block; margin: 12px 0; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.stepup_title() }" [isModal]="true" />
    <ion-content class="ion-padding">
      @if (isImpossible()) {
        <p>{{ i18n.stepup_impossible() }}</p>
      } @else if (isChecking()) {
        <ion-spinner class="center" />
      } @else {
        <p>{{ i18n.stepup_intro() }}</p>
        @if (hasPasskey()) {
          <ion-button expand="block" [disabled]="isBusy()" (click)="confirmWithPasskey()">{{ i18n.stepup_passkey() }}</ion-button>
        }
        @if (hasPassword()) {
          <okr-step-up-form [(formData)]="credentials" [i18n]="i18n" [autofocus]="!hasPasskey()"
            (valid)="isFormValid.set($event)" (submitted)="confirmWithPassword()" />
        }
        @if (message(); as message) {
          <ion-note class="message" color="danger" role="alert">{{ message }}</ion-note>
        }
        @if (hasPassword()) {
          <ion-button expand="block" [fill]="hasPasskey() ? 'outline' : 'solid'" [disabled]="!isFormValid() || isBusy()"
            (click)="confirmWithPassword()">{{ i18n.stepup_password() }}</ion-button>
        }
      }
    </ion-content>
  `,
})
export class StepUpModal implements OnDestroy {
  private readonly stepUpService = inject(StepUpService);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly i18n = inject(I18nService).translateAll(AUTH_I18N_KEYS) as AuthI18n;

  protected readonly credentials = signal<StepUpCredentials>({ password: '' });
  protected readonly isFormValid = signal(false);
  protected readonly isBusy = signal(false);
  protected readonly isChecking = signal(true);
  protected readonly message = signal('');
  /** undefined: not known (yet), e.g. because the server could not be asked */
  protected readonly hasPasskey = signal<boolean | undefined>(undefined);
  /** false: the account has no email, so there is no password to check */
  protected readonly hasPassword = signal(this.stepUpService.hasEmail());
  protected readonly isImpossible = computed(() => !this.hasPassword() && this.hasPasskey() === false);

  constructor() {
    void this.checkPasskey();
  }

  public ngOnDestroy(): void {
    this.stepUpService.close();
    this.credentials.set({ password: '' });
  }

  protected confirmWithPassword(): Promise<void> {
    return this.confirm('password', () => this.stepUpService.withPassword(this.credentials().password));
  }

  protected confirmWithPasskey(): Promise<void> {
    return this.confirm('passkey', () => this.stepUpService.withPasskey());
  }

  private async checkPasskey(): Promise<void> {
    const limit = setTimeout(() => this.isChecking.set(false), PASSKEY_CHECK_MS);
    try {
      this.hasPasskey.set(await this.stepUpService.hasPasskey());
    } catch {
      // offline or an outage: a password attempt says so itself
      if (!this.hasPassword()) this.message.set(this.i18n.stepup_error_network());
    } finally {
      clearTimeout(limit);
      this.isChecking.set(false);
    }
  }

  private async confirm(method: 'password' | 'passkey', attempt: () => Promise<void>): Promise<void> {
    if (this.isBusy()) return;
    this.isBusy.set(true);
    this.message.set('');
    try {
      await attempt();
      // this dialog, not the topmost overlay: if it was closed meanwhile, that would be the person's own form
      await dismissOverlay(this.element.nativeElement.closest('ion-modal'), undefined, 'confirm');
    } catch (error) {
      this.showFailure(error, method);
    } finally {
      this.isBusy.set(false);
    }
  }

  private showFailure(error: unknown, method: 'password' | 'passkey'): void {
    // its sentence points to the password
    const passkeyFailed = this.hasPassword() ? this.i18n.stepup_error_passkey() : this.i18n.stepup_error_general();
    switch (toStepUpFailure(error)) {
      case 'cancelled': return;
      case 'tooMany': return this.message.set(this.i18n.stepup_error_tooMany());
      case 'network': return this.message.set(this.i18n.stepup_error_network());
      case 'notSelf': return this.message.set(this.i18n.stepup_error_notSelf());
      case 'noEmail':
        this.hasPassword.set(false);
        return this.message.set(this.i18n.stepup_error_noPassword());
      case 'noPasskey':
        this.hasPasskey.set(false);
        return this.message.set(passkeyFailed);
      case 'wrong':
        return this.message.set(method === 'password' ? this.i18n.stepup_error_wrongPassword() : passkeyFailed);
      default:
        return this.message.set(this.i18n.stepup_error_general());
    }
  }
}
