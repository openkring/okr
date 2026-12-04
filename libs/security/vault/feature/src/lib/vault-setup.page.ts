import { Component, computed, inject, input, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { Router, RouterLink } from '@angular/router';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonContent, IonGrid, IonIcon, IonRow, IonText } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { Checkbox, CheckboxI18n, ErrorNote, Header, PasswordInput, PasswordInputI18n, Spinner, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat, fill, getTodayStr } from '@okr/shared-util-core';
import {
  generateRecoveryCode, KIT_CHECK_COUNT, MAX_VAULT_PASSWORD, newVaultSetupFormModel, VaultSetupFormModel, VaultSetupStep, vaultSetupValidations,
} from '@okr/security-vault-util';
import { VaultStrength } from '@okr/security-vault-ui';

import { printRecoveryKit } from './recovery-kit.pdf';
import { VaultStore } from './vault.store';

/**
 * First use of the vault (§10.2 Setup): the recovery promise (§7.1, to be confirmed), the vault password,
 * the recovery kit (shown once, printable), four characters of the kit typed back, then the keys and the
 * personal vault are created and a passkey is offered. Route `/vault/setup`.
 */
@Component({
  selector: 'okr-vault-setup-page',
  standalone: true,
  imports: [
    RouterLink, SvgIconPipe, Header, Checkbox, PasswordInput, TextInput, ErrorNote, Spinner, VaultStrength,
    IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonGrid, IonRow, IonCol, IonButton, IonIcon, IonText,
  ],
  styles: [`
    .wrap { max-width: 640px; margin: 0 auto; }
    .code { font-family: ui-monospace, monospace; font-size: 20px; font-weight: 600; letter-spacing: 2px; word-break: break-all;
            border: 2px solid var(--ion-color-medium); border-radius: 8px; padding: 12px 16px; margin: 12px 0; text-align: center; }
    .actions { display: flex; gap: 8px; justify-content: space-between; margin-top: 12px; }
    .error { display: block; padding: 8px 0; }
  `],
  template: `
    @let i18n = store.i18n;
    <okr-header [i18n]="{ title: i18n.setup_title() }" />
    <ion-content class="ion-padding">
      <div class="wrap">
        @if (vaultFailed()) {
          <ion-card>
            <ion-card-content>
              <ion-text color="danger" class="error" role="alert">{{ store.lastErrorText() || i18n.error_failed() }}</ion-text>
              <ion-button expand="block" (click)="createPersonalVault()" [disabled]="store.isBusy()">{{ i18n.setup_retry() }}</ion-button>
            </ion-card-content>
          </ion-card>
        } @else if (done()) {
          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n.setup_doneTitle() }}</ion-card-title></ion-card-header>
            <ion-card-content>
              @if (passkeyAdded()) {
                <p>{{ i18n.setup_passkeyAdded() }}</p>
              } @else {
                <p>{{ i18n.setup_passkeyText() }}</p>
                <ion-button expand="block" (click)="addPasskey()" [disabled]="store.isBusy()">
                  <ion-icon slot="start" src="{{ 'key' | svgIcon }}" />
                  {{ i18n.setup_passkeyAdd() }}
                </ion-button>
              }
              @if (store.lastErrorText(); as error) { <ion-text color="danger" class="error" role="alert">{{ error }}</ion-text> }
              <ion-button expand="block" [fill]="passkeyAdded() ? 'solid' : 'clear'" (click)="open()">
                {{ passkeyAdded() ? i18n.setup_open() : i18n.setup_passkeyLater() }}
              </ion-button>
            </ion-card-content>
          </ion-card>
        } @else if (store.status() !== 'noKeys' && !creating()) {
          <ion-card>
            <ion-card-content>
              <p>{{ i18n.error_keysExist() }}</p>
              <ion-button expand="block" [routerLink]="vaultUrl()">{{ i18n.setup_open() }}</ion-button>
            </ion-card-content>
          </ion-card>
        } @else {
          @switch (step()) {
            @case ('promise') {
              <p>{{ i18n.setup_intro() }}</p>
              <ion-card>
                <ion-card-header><ion-card-title>{{ i18n.setup_promiseTitle() }}</ion-card-title></ion-card-header>
                <ion-card-content>
                  <p>{{ i18n.setup_promise() }}</p>
                  <okr-checkbox [checked]="formData().promiseAccepted" (checkedChange)="patch({ promiseAccepted: $event })"
                    [i18n]="promiseI18n()" [readOnly]="false" />
                  @if (touched()) { <okr-error-note [errors]="errors('promiseAccepted')" /> }
                </ion-card-content>
              </ion-card>
              <div class="actions">
                <span></span>
                <ion-button (click)="next('password')" [disabled]="errors('promiseAccepted').length > 0">{{ i18n.next() }}</ion-button>
              </div>
            }
            @case ('password') {
              <ion-card>
                <ion-card-header><ion-card-title>{{ i18n.setup_passwordTitle() }}</ion-card-title></ion-card-header>
                <ion-card-content class="ion-no-padding">
                  <p class="ion-padding-horizontal">{{ i18n.setup_passwordText() }}</p>
                  <ion-grid>
                    <ion-row>
                      <ion-col size="12">
                        <okr-password-input [i18n]="passwordI18n()" [value]="formData().password" (valueChange)="patch({ password: $event })"
                          [maxLength]="maxPassword" [copyable]="false" [showHelper]="false" autocomplete="new-password" />
                        <okr-vault-strength [value]="formData().password" [i18n]="i18n" />
                        @if (formData().password) { <okr-error-note [errors]="errors('password')" /> }
                      </ion-col>
                      <ion-col size="12">
                        <okr-password-input [i18n]="password2I18n()" [value]="formData().password2" (valueChange)="patch({ password2: $event })"
                          [maxLength]="maxPassword" [copyable]="false" [showHelper]="false" autocomplete="new-password" />
                        @if (formData().password2) { <okr-error-note [errors]="errors('password2')" /> }
                      </ion-col>
                    </ion-row>
                  </ion-grid>
                </ion-card-content>
              </ion-card>
              <div class="actions">
                <ion-button fill="clear" (click)="go('promise')">{{ i18n.back() }}</ion-button>
                <ion-button (click)="next('kit')" [disabled]="errors('password').length > 0 || errors('password2').length > 0">{{ i18n.next() }}</ion-button>
              </div>
            }
            @case ('kit') {
              <ion-card>
                <ion-card-header><ion-card-title>{{ i18n.setup_kitTitle() }}</ion-card-title></ion-card-header>
                <ion-card-content>
                  <p>{{ i18n.setup_kitText() }}</p>
                  <div class="code" aria-live="polite">{{ formData().recoveryCode }}</div>
                  <ion-button expand="block" fill="outline" (click)="printKit()">
                    <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
                    {{ i18n.setup_kitPrint() }}
                  </ion-button>
                </ion-card-content>
              </ion-card>
              <div class="actions">
                <ion-button fill="clear" (click)="go('password')">{{ i18n.back() }}</ion-button>
                <ion-button (click)="next('check')">{{ i18n.next() }}</ion-button>
              </div>
            }
            @case ('check') {
              <ion-card>
                <ion-card-header><ion-card-title>{{ i18n.setup_kitCheckTitle() }}</ion-card-title></ion-card-header>
                <ion-card-content class="ion-no-padding">
                  <p class="ion-padding-horizontal">{{ i18n.setup_kitCheckText() }}</p>
                  <ion-grid>
                    <ion-row>
                      @for (pos of formData().kitPositions; track $index; let i = $index) {
                        <ion-col size="6" size-md="3">
                          <okr-text-input [i18n]="kitI18n(pos)" [value]="formData().kitAnswer[i]" (valueChange)="setKitChar(i, $event)"
                            [maxLength]="1" [readOnly]="false" [clearInput]="false" [autofocus]="i === 0" />
                        </ion-col>
                      }
                    </ion-row>
                  </ion-grid>
                  @if (kitComplete()) { <div class="ion-padding-horizontal"><okr-error-note [errors]="errors('kitAnswer')" /></div> }
                </ion-card-content>
              </ion-card>
              @if (store.lastErrorText(); as error) { <ion-text color="danger" class="error" role="alert">{{ error }}</ion-text> }
              @if (store.isBusy()) { <okr-spinner /> }
              <div class="actions">
                <ion-button fill="clear" (click)="go('kit')" [disabled]="store.isBusy()">{{ i18n.back() }}</ion-button>
                <ion-button (click)="create()" [disabled]="!formValid() || store.isBusy()">
                  <ion-icon slot="start" src="{{ 'shield' | svgIcon }}" />
                  {{ i18n.setup_create() }}
                </ion-button>
              </div>
            }
          }
        }
      </div>
    </ion-content>
  `,
})
export class VaultSetupPage {
  protected readonly store = inject(VaultStore);
  private readonly router = inject(Router);

  /** where the member goes once the vault is ready */
  public readonly vaultUrl = input('/vault');

  protected readonly maxPassword = MAX_VAULT_PASSWORD;
  // the recovery code is generated here once and handed to the store with the password (setupKeys)
  protected readonly formData = signal<VaultSetupFormModel>(newVaultSetupFormModel(generateRecoveryCode()));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly setupForm = form(this.formData, (path) => validateVestTree(path, vaultSetupValidations as any));
  private readonly validationResult = vestErrors(this.setupForm);
  protected readonly formValid = computed(() => this.setupForm().valid());

  protected readonly step = computed(() => this.formData().step);
  protected readonly touched = signal(false);
  protected readonly done = signal(false);
  /** the keys exist, but writing the personal vault failed: the error and a retry instead of «bereit» */
  protected readonly vaultFailed = signal(false);
  /** keys are being created on this page: the status turns 'unlocked' before the vault exists */
  protected readonly creating = signal(false);
  protected readonly passkeyAdded = signal(false);
  protected readonly kitComplete = computed(() => this.formData().kitAnswer.filter((c) => !!c?.trim()).length === KIT_CHECK_COUNT);

  protected readonly promiseI18n = computed(() => ({ name: 'promise', label: this.store.i18n.setup_promiseCheck(), helper: '' }) as CheckboxI18n);
  protected readonly passwordI18n = computed(() => ({ name: 'vaultPassword', label: this.store.i18n.setup_passwordLabel(), placeholder: '' }) as PasswordInputI18n);
  protected readonly password2I18n = computed(() => ({ name: 'vaultPassword2', label: this.store.i18n.setup_password2Label(), placeholder: '' }) as PasswordInputI18n);
  protected kitI18n(pos: number): TextInputI18n {
    return { name: `kit${pos}`, label: fill(this.store.i18n.setup_kitPosition(), { n: pos + 1 }), placeholder: '' } as TextInputI18n;
  }

  protected errors(field: keyof VaultSetupFormModel): string[] {
    return this.validationResult().getErrors(field);
  }

  protected patch(p: Partial<VaultSetupFormModel>): void {
    this.touched.set(true);
    this.formData.update((m) => ({ ...m, ...p }));
  }

  protected setKitChar(i: number, value: string): void {
    this.formData.update((m) => {
      const kitAnswer = [...m.kitAnswer];
      kitAnswer[i] = (value ?? '').slice(0, 1).toUpperCase();
      return { ...m, kitAnswer };
    });
  }

  protected go(step: VaultSetupStep): void {
    this.store.clearError();
    this.formData.update((m) => ({ ...m, step }));
  }

  /** moves on only when the current step is valid */
  protected next(step: VaultSetupStep): void {
    this.touched.set(true);
    const current = this.step();
    const blocking = current === 'promise' ? this.errors('promiseAccepted') : current === 'password' ? [...this.errors('password'), ...this.errors('password2')] : [];
    if (blocking.length) return;
    this.go(step);
  }

  protected async printKit(): Promise<void> {
    const i = this.store.i18n;
    const today = convertDateFormatToString(getTodayStr(DateFormat.StoreDate), DateFormat.StoreDate, DateFormat.ViewDate, false);
    await printRecoveryKit(this.formData().recoveryCode, {
      docTitle: i.kit_docTitle(), docText: i.kit_docText(), codeLabel: i.kit_codeLabel(), created: fill(i.kit_created(), { date: today }),
    });
  }

  protected async create(): Promise<void> {
    if (!this.formValid() || this.store.isBusy()) return;
    const { password, recoveryCode } = this.formData();
    this.creating.set(true);
    const ok = await this.store.setupKeys(password, recoveryCode);
    if (!ok) {
      this.creating.set(false);
      return;
    }
    // the secrets served: drop them from the page
    this.formData.update((m) => ({ ...m, password: '', password2: '', recoveryCode: '', kitAnswer: m.kitAnswer.map(() => '') }));
    await this.createPersonalVault();
  }

  /**
   * The personal vault after the keys: success only when it was written (an existing one counts, e.g.
   * after replaced keys). Otherwise the error stays on screen with «Erneut versuchen».
   */
  protected async createPersonalVault(): Promise<void> {
    const personKey = this.store.appStore.currentUser()?.personKey ?? '';
    const key = await this.store.createVault({ ownerKind: 'person', ownerKey: personKey, name: this.store.i18n.vault_personalName() });
    const exists = !key && this.store.lastError() === 'vaultExists';
    if (exists) this.store.clearError();
    this.vaultFailed.set(!key && !exists);
    this.done.set(!!key || exists);
  }

  protected async addPasskey(): Promise<void> {
    this.store.clearError();
    if (await this.store.addPasskey()) this.passkeyAdded.set(true);
  }

  protected async open(): Promise<void> {
    this.store.clearError();
    await this.router.navigateByUrl(this.vaultUrl());
  }
}
