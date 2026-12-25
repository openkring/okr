import { Component, computed, ElementRef, inject, input, OnDestroy, signal } from '@angular/core';
import { IonButton, IonContent, IonNote } from '@ionic/angular';

import { TENANT_SWITCHER_I18N_KEYS } from '@okr/aoc-util';
import { StepUpForm } from '@okr/auth-ui';
import { AUTH_I18N_KEYS, AuthI18n, StepUpCredentials } from '@okr/auth-util';
import { I18nService } from '@okr/shared-i18n';
import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

import type { HandoffResult } from './tenant-handoff';

/**
 * «Mit {app} verbinden»: the first switch to a login that is not linked yet asks for its password.
 * «Verbinden» links the two logins, so later switches need no login. «In der App anmelden» opens the
 * app at its own login and links nothing: for a login without password (passkey only) or a person who
 * would rather sign in there. A wrong password is shown here and the dialog stays open.
 * Loaded on demand by promptLink only. No edit dialog, so no change-confirmation (MODAL_ALLOWLIST).
 */
@Component({
  selector: 'okr-tenant-link-modal',
  standalone: true,
  imports: [Header, StepUpForm, IonButton, IonContent, IonNote],
  styles: [`
    p { margin-top: 0; }
    .message { display: block; margin: 12px 0; }
    .plain { margin-top: 24px; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content class="ion-padding">
      <p>{{ intro() }}</p>
      <okr-step-up-form [(formData)]="credentials" [i18n]="authI18n" [autofocus]="true"
        (valid)="isFormValid.set($event)" (submitted)="link()" />
      @if (message(); as message) {
        <ion-note class="message" color="danger" role="alert">{{ message }}</ion-note>
      }
      <ion-button expand="block" [disabled]="!isFormValid() || isBusy()" (click)="link()">{{ i18n.switcher_link_confirm() }}</ion-button>
      <p class="plain">{{ plainHint() }}</p>
      <ion-button expand="block" fill="outline" [disabled]="isBusy()" (click)="openPlain()">{{ i18n.switcher_link_plain() }}</ion-button>
    </ion-content>
  `,
})
export class TenantLinkModal implements OnDestroy {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly i18nService = inject(I18nService);
  protected readonly i18n = this.i18nService.translateAll(TENANT_SWITCHER_I18N_KEYS);
  protected readonly authI18n = this.i18nService.translateAll(AUTH_I18N_KEYS) as AuthI18n;

  // inputs
  public readonly appName = input.required<string>();
  /** Both run synchronously inside the tap: they may open a tab, which Safari blocks after an await. */
  public readonly onLink = input.required<(password: string) => Promise<HandoffResult | undefined>>();
  public readonly onPlain = input.required<() => void>();

  protected readonly credentials = signal<StepUpCredentials>({ password: '' });
  protected readonly isFormValid = signal(false);
  protected readonly isBusy = signal(false);
  protected readonly message = signal('');

  protected readonly title = computed(() => fill(this.i18n.switcher_link_title(), { app: this.appName() }));
  protected readonly intro = computed(() => fill(this.i18n.switcher_link_message(), { app: this.appName() }));
  protected readonly plainHint = computed(() => fill(this.i18n.switcher_link_plainHint(), { app: this.appName() }));

  public ngOnDestroy(): void {
    this.credentials.set({ password: '' });
  }

  protected async link(): Promise<void> {
    if (this.isBusy()) return;
    this.isBusy.set(true);
    this.message.set('');
    try {
      const result = await this.onLink()(this.credentials().password);
      const error = result && 'error' in result ? result.error : undefined;
      if (error === 'wrong-password') return this.message.set(this.i18n.switcher_link_wrong());
      if (error === 'too-many-attempts') return this.message.set(this.i18n.switcher_link_tooMany());
      await this.close('confirm');
    } finally {
      this.isBusy.set(false);
    }
  }

  protected async openPlain(): Promise<void> {
    this.onPlain()();
    await this.close('confirm');
  }

  /** this dialog, not the topmost overlay: it may have been closed while the server was asked */
  private async close(role: string): Promise<void> {
    await dismissOverlay(this.element.nativeElement.closest('ion-modal'), undefined, role);
  }
}
