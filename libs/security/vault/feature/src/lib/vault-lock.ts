import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonText } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { PasswordInput, PasswordInputI18n, Spinner, TextInput, TextInputI18n } from '@okr/shared-ui';
import { MAX_VAULT_PASSWORD } from '@okr/security-vault-util';

import { VaultStore } from './vault.store';

type LockMode = 'choose' | 'password' | 'recovery';

/**
 * The lock screen (§10.2): «Mit Passkey entsperren» first, then «Mit Passwort» and «Notfall-Kit
 * verwenden». Without account keys it offers the setup instead. All unlocking happens in the store.
 */
@Component({
  selector: 'okr-vault-lock',
  standalone: true,
  imports: [RouterLink, SvgIconPipe, PasswordInput, TextInput, Spinner, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonButton, IonIcon, IonText],
  styles: [`
    :host { display: block; max-width: 480px; margin: 0 auto; padding-top: 5vh; }
    .lock-icon { font-size: 56px; color: var(--ion-color-medium); display: block; margin: 0 auto 8px; }
    ion-card-title { text-align: center; }
    .error { display: block; padding: 8px 0; }
  `],
  template: `
    @let i18n = store.i18n;
    <ion-card>
      <ion-card-header>
        <ion-icon class="lock-icon" src="{{ 'lock-closed' | svgIcon }}" aria-hidden="true" />
        <ion-card-title>{{ store.status() === 'noKeys' ? i18n.lock_noKeys() : i18n.lock_title() }}</ion-card-title>
      </ion-card-header>
      <ion-card-content>
        @if (store.status() === 'noKeys') {
          <p>{{ i18n.setup_intro() }}</p>
          <ion-button expand="block" [routerLink]="setupUrl()">
            <ion-icon slot="start" src="{{ 'shield' | svgIcon }}" />
            {{ i18n.lock_setup() }}
          </ion-button>
        } @else {
          <p>{{ i18n.lock_text() }}</p>
          @switch (mode()) {
            @case ('password') {
              <okr-password-input [i18n]="passwordI18n()" [value]="password()" (valueChange)="password.set($event)"
                [maxLength]="maxPassword" [copyable]="false" [showHelper]="false" autocomplete="current-password" (keyup.enter)="unlockPassword()" />
              <ion-button expand="block" (click)="unlockPassword()" [disabled]="!password() || store.isBusy()">
                <ion-icon slot="start" src="{{ 'lock-open' | svgIcon }}" />
                {{ i18n.lock_unlock() }}
              </ion-button>
            }
            @case ('recovery') {
              <okr-text-input [i18n]="recoveryI18n()" [value]="recovery()" (valueChange)="recovery.set($event)"
                [maxLength]="40" [readOnly]="false" [autofocus]="true" (keyup.enter)="unlockRecovery()" />
              <ion-button expand="block" (click)="unlockRecovery()" [disabled]="!recovery() || store.isBusy()">
                <ion-icon slot="start" src="{{ 'lock-open' | svgIcon }}" />
                {{ i18n.lock_unlock() }}
              </ion-button>
            }
            @default {
              <ion-button expand="block" (click)="unlockPasskey()" [disabled]="store.isBusy()">
                <ion-icon slot="start" src="{{ 'key' | svgIcon }}" />
                {{ i18n.lock_passkey() }}
              </ion-button>
            }
          }
          @if (store.isBusy()) {
            <okr-spinner />
          }
          @if (store.lastErrorText(); as error) {
            <ion-text color="danger" class="error" role="alert">{{ error }}</ion-text>
          }
          @if (mode() !== 'password') {
            <ion-button expand="block" fill="clear" (click)="setMode('password')">{{ i18n.lock_password() }}</ion-button>
          }
          @if (mode() !== 'recovery') {
            <ion-button expand="block" fill="clear" (click)="setMode('recovery')">{{ i18n.lock_recovery() }}</ion-button>
          }
          @if (mode() !== 'choose') {
            <ion-button expand="block" fill="clear" (click)="setMode('choose')">{{ i18n.lock_passkey() }}</ion-button>
          }
        }
      </ion-card-content>
    </ion-card>
  `,
})
export class VaultLock {
  protected readonly store = inject(VaultStore);

  /** where «Tresor einrichten» leads */
  public readonly setupUrl = input('/vault/setup');

  protected readonly maxPassword = MAX_VAULT_PASSWORD;
  protected readonly mode = signal<LockMode>('choose');
  protected readonly password = signal('');
  protected readonly recovery = signal('');

  protected readonly passwordI18n = computed(() => ({ name: 'vaultPassword', label: this.store.i18n.lock_passwordLabel(), placeholder: '' }) as PasswordInputI18n);
  protected readonly recoveryI18n = computed(() => ({
    name: 'recoveryCode', label: this.store.i18n.lock_recoveryLabel(), placeholder: this.store.i18n.lock_recoveryPlaceholder(),
  }) as TextInputI18n);

  protected setMode(mode: LockMode): void {
    this.store.clearError();
    this.mode.set(mode);
  }

  protected async unlockPasskey(): Promise<void> {
    await this.store.unlockWithPasskey();
  }

  protected async unlockPassword(): Promise<void> {
    const pw = this.password();
    if (!pw || this.store.isBusy()) return;
    const ok = await this.store.unlockWithPassword(pw);
    if (ok) this.password.set(''); // never keep the secret in the component once it served
  }

  protected async unlockRecovery(): Promise<void> {
    const code = this.recovery();
    if (!code || this.store.isBusy()) return;
    const ok = await this.store.unlockWithRecovery(code);
    if (ok) this.recovery.set('');
  }
}
