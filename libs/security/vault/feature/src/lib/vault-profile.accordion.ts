import { Component, computed, effect, inject, input, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IonAccordion, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorBanner } from '@okr/shared-ui';
import { convertDateFormatToString, DateFormat, fill, getTodayStr, hasRole } from '@okr/shared-util-core';
import { generateRecoveryCode } from '@okr/security-vault-util';

import { printRecoveryKit } from './recovery-kit.pdf';
import { VaultAutoLock } from './vault-auto-lock';
import { VaultStore } from './vault.store';

/**
 * «Tresor» panel of Profil › Sicherheit (spec 1.196, Task 14): setting the vault up or unlocking it, the
 * unlock methods (add a passkey, change the vault password, a new recovery kit), the auto-lock time and the way to «Mein Tresor».
 * Admins also reach «Tresor-Treuhänder»; trustees reach their recovery list.
 *
 * Created lazily by the profile page (`import('@okr/security-vault-feature')`, Pattern A), so no vault
 * code or crypto library is in the profile chunk. The new kit is shown inline, not in a modal: it is one
 * generated code to print and confirm, nothing is typed.
 */
@Component({
  selector: 'okr-vault-profile-accordion',
  standalone: true,
  imports: [RouterLink, SvgIconPipe, ErrorBanner, VaultAutoLock, IonAccordion, IonItem, IonLabel, IonList, IonNote, IonButton, IonIcon, IonCard, IonCardHeader, IonCardTitle, IonCardContent],
  styles: [`
    .code { font-family: monospace; font-size: 1.2em; letter-spacing: 1px; text-align: center; padding: 12px 0; user-select: all; }
  `],
  template: `
    @let i18n = store.i18n;
    <ion-accordion toggle-icon-slot="start" value="vault">
      <ion-item slot="header" [color]="color()">
        <ion-label>{{ i18n.title() }}</ion-label>
      </ion-item>
      <div slot="content">
        <ion-item lines="none">
          <ion-label class="ion-text-wrap">{{ i18n.profile_intro() }}</ion-label>
        </ion-item>
        <okr-error-banner [message]="store.lastErrorText()" (dismiss)="store.clearError()" />
        @if (notice()) {
          <ion-item lines="none">
            <ion-note color="success" class="ion-text-wrap">{{ notice() }}</ion-note>
          </ion-item>
        }
        <ion-list lines="full">
          @switch (store.status()) {
            @case ('noKeys') {
              <ion-item button [detail]="true" routerLink="/vault/setup">
                <ion-icon slot="start" src="{{ 'shield' | svgIcon }}" />
                <ion-label>{{ i18n.lock_setup() }}</ion-label>
              </ion-item>
            }
            @case ('locked') {
              <ion-item lines="none">
                <ion-note class="ion-text-wrap">{{ i18n.profile_unlockHint() }}</ion-note>
              </ion-item>
              <ion-item button [detail]="true" routerLink="/vault">
                <ion-icon slot="start" src="{{ 'lock-open' | svgIcon }}" />
                <ion-label>{{ i18n.profile_unlock() }}</ion-label>
              </ion-item>
            }
            @case ('unlocked') {
              <ion-item lines="none">
                <ion-label class="ion-text-wrap">
                  <h3>{{ i18n.profile_methods() }}</h3>
                  <p>{{ i18n.profile_methodsText() }}</p>
                </ion-label>
              </ion-item>
              <ion-item button [disabled]="store.isBusy()" (click)="addPasskey()">
                <ion-icon slot="start" src="{{ 'key' | svgIcon }}" />
                <ion-label>{{ i18n.profile_addPasskey() }}</ion-label>
              </ion-item>
              <ion-item button [disabled]="store.isBusy()" (click)="store.openChangePassword()">
                <ion-icon slot="start" src="{{ 'key' | svgIcon }}" />
                <ion-label>{{ i18n.profile_changePassword() }}</ion-label>
              </ion-item>
              <ion-item button [disabled]="store.isBusy() || !!kitCode()" (click)="startKit()">
                <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
                <ion-label>{{ i18n.profile_newKit() }}</ion-label>
              </ion-item>
              <ion-item button (click)="store.lock()">
                <ion-icon slot="start" src="{{ 'lock-closed' | svgIcon }}" />
                <ion-label>{{ i18n.profile_lock() }}</ion-label>
              </ion-item>
            }
          }
        </ion-list>
        @if (kitCode(); as code) {
          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n.newKit_title() }}</ion-card-title></ion-card-header>
            <ion-card-content>
              <p>{{ i18n.newKit_text() }}</p>
              <div class="code" aria-live="polite">{{ code }}</div>
              <ion-button expand="block" fill="outline" (click)="printKit(code)">
                <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
                {{ i18n.setup_kitPrint() }}
              </ion-button>
              <ion-button expand="block" [disabled]="store.isBusy() || saving()" (click)="saveKit(code)">{{ i18n.newKit_save() }}</ion-button>
              <ion-button expand="block" fill="clear" color="medium" (click)="kitCode.set(undefined)">{{ i18n.cancel() }}</ion-button>
            </ion-card-content>
          </ion-card>
        }
        <okr-vault-auto-lock />
        <ion-list lines="full">
          <ion-item button [detail]="true" routerLink="/vault">
            <ion-icon slot="start" src="{{ 'lock-closed' | svgIcon }}" />
            <ion-label>{{ i18n.profile_open() }}</ion-label>
          </ion-item>
          @if (isAdmin()) {
            <ion-item button [detail]="true" routerLink="/vault/trustees">
              <ion-icon slot="start" src="{{ 'people' | svgIcon }}" />
              <ion-label>{{ i18n.profile_trustees() }}</ion-label>
            </ion-item>
          }
          @if (isTrustee()) {
            <ion-item button [detail]="true" routerLink="/vault/recovery">
              <ion-icon slot="start" src="{{ 'shield' | svgIcon }}" />
              <ion-label>{{ i18n.profile_recovery() }}</ion-label>
            </ion-item>
          }
        </ion-list>
      </div>
    </ion-accordion>
  `,
})
export class VaultProfileAccordion implements OnInit {
  protected readonly store = inject(VaultStore);

  // inputs
  public readonly color = input('primary');

  /** the new recovery code while it is shown; never stored anywhere else */
  protected readonly kitCode = signal<string | undefined>(undefined);
  protected readonly saving = signal(false);
  protected readonly notice = signal('');

  private readonly me = computed(() => this.store.appStore.currentUser()?.personKey ?? '');
  protected readonly isAdmin = computed(() => hasRole('admin', this.store.appStore.currentUser()));
  protected readonly isTrustee = computed(() => !!this.store.backupKey()?.trusteePersonKeys.includes(this.me()));

  constructor() {
    // a lock (auto-lock included) drops an unsaved kit: it could no longer be saved anyway
    effect(() => {
      if (this.store.status() !== 'unlocked') this.kitCode.set(undefined);
    });
  }

  public ngOnInit(): void {
    void this.store.loadBackupKey();
  }

  protected async addPasskey(): Promise<void> {
    this.notice.set('');
    if (await this.store.addPasskey()) this.notice.set(this.store.i18n.profile_passkeyAdded());
  }

  protected startKit(): void {
    this.notice.set('');
    this.kitCode.set(generateRecoveryCode());
  }

  protected async printKit(code: string): Promise<void> {
    const i = this.store.i18n;
    const today = convertDateFormatToString(getTodayStr(DateFormat.StoreDate), DateFormat.StoreDate, DateFormat.ViewDate, false);
    await printRecoveryKit(code, {
      docTitle: i.kit_docTitle(), docText: i.kit_docText(), codeLabel: i.kit_codeLabel(), created: fill(i.kit_created(), { date: today }),
    });
  }

  protected async saveKit(code: string): Promise<void> {
    this.saving.set(true);
    try {
      if (await this.store.replaceRecoveryCode(code)) {
        this.kitCode.set(undefined);
        this.notice.set(this.store.i18n.newKit_done());
      }
    } finally {
      this.saving.set(false);
    }
  }
}
