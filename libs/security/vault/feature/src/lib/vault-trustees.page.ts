import { Component, computed, effect, inject, OnInit, signal, untracked } from '@angular/core';
import { IonButton, IonContent, IonIcon, IonItem, IonLabel } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

import { ChangeConfirmation, ChangeConfirmationI18n, ErrorBanner, Header } from '@okr/shared-ui';
import { newVaultTrusteesFormModel, VaultTrusteesFormModel } from '@okr/security-vault-util';
import { VaultTrusteesForm } from '@okr/security-vault-ui';

import { VaultLock } from './vault-lock';
import { VaultRecoveryList } from './vault-recovery-list';
import { VaultTrusteeChange } from './vault-trustee-change';
import { VaultStore } from './vault.store';

/**
 * «Tresor-Treuhänder» (§7.1, admin): without a backup key it sets one up (trustees + threshold, this
 * device is the dealer); with one it shows who the trustees are, the trustee changes and the recoveries (trustees).
 * §15.2: an admin who is a current trustee edits the list in the same form; its save proposes a trustee change
 * («Treuhänder-Wechsel beantragen») instead of dealing a key. The vault must be unlocked: the dealer signs every part.
 * §15.1: admins see «Backup-Schlüssel noch nicht bestätigt» with the re-sign button while the key is unsigned,
 * and «Backup-Schlüssel ungültig» when its signature does not verify.
 */
@Component({
  selector: 'okr-vault-trustees-page',
  standalone: true,
  imports: [SvgIconPipe, Header, ErrorBanner, ChangeConfirmation, VaultLock, VaultTrusteesForm, VaultRecoveryList, VaultTrusteeChange, IonContent, IonItem, IonLabel, IonButton, IonIcon],
  template: `
    @let i18n = store.i18n;
    <okr-header [i18n]="{ title: i18n.trustees_title() }" />
    @if (store.isUnlocked() && store.backupKeyLoaded() && canEdit() && showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content>
      @if (!store.isUnlocked()) {
        <okr-vault-lock [setupUrl]="setupUrl" />
      } @else {
        <okr-error-banner [message]="store.lastErrorText()" (dismiss)="store.clearError()" />
        <ion-item lines="none">
          <ion-label class="ion-text-wrap">{{ i18n.trustees_intro() }}</ion-label>
        </ion-item>
        @if (store.backupKeyLoaded()) {
          @if (store.backupInvalid()) {
            <ion-item lines="none" color="danger">
              <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
              <ion-label class="ion-text-wrap">{{ i18n.backup_invalid() }}</ion-label>
            </ion-item>
          } @else if (store.backupUnconfirmed()) {
            <!-- §15.1: admins only (backupUnconfirmed checks the role); the dealer re-signs once -->
            <ion-item lines="none" color="warning">
              <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
              <ion-label class="ion-text-wrap">{{ i18n.backup_unconfirmed() }}</ion-label>
              @if (store.canResignBackupKey()) {
                <ion-button slot="end" (click)="store.resignBackupKey()" [disabled]="store.isBusy()">{{ i18n.backup_resign() }}</ion-button>
              }
            </ion-item>
          }
          @if (store.trusteeChangeToComplete(); as c) {
            <ion-item lines="none" color="warning">
              <ion-icon slot="start" src="{{ 'people' | svgIcon }}" />
              <ion-label class="ion-text-wrap">{{ i18n.change_completeBanner() }}</ion-label>
              <ion-button slot="end" (click)="store.completeTrusteeChange(c.okey)" [disabled]="store.isBusy()">{{ i18n.change_complete() }}</ion-button>
            </ion-item>
          }
          @if (store.backupKey()) {
            <okr-vault-trustee-change />
          }
          @if (canEdit() && showForm()) {
            <okr-vault-trustees-form [formData]="formData()" (formDataChange)="formData.set($event)" [i18n]="i18n"
              [candidates]="candidates()" [readOnly]="store.isBusy()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
          }
          @if (store.backupKey()) {
            <okr-vault-recovery-list />
          }
        }
      }
    </ion-content>
  `,
})
export class VaultTrusteesPage implements OnInit {
  protected readonly store = inject(VaultStore);
  protected readonly setupUrl = '/vault/setup';

  protected readonly candidates = computed(() => this.store.appStore.allPersons().map((p) => ({ key: p.okey, name: `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() || p.okey })));

  protected readonly formData = signal<VaultTrusteesFormModel>(newVaultTrusteesFormModel());
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  /** set up a backup key (none yet), or propose a trustee change (§15.2: admin, current trustee, no change open) */
  protected readonly canEdit = computed(() => !this.store.backupKey() || this.store.canProposeTrusteeChange());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.store.i18n.cancel(),
    save: this.store.backupKey() ? this.store.i18n.change_propose() : this.store.i18n.trustees_save(),
  }) as ChangeConfirmationI18n);

  constructor() {
    // seed the form with the current list once the backup key is there, never over the user's edits
    effect(() => {
      const b = this.store.backupKey();
      untracked(() => {
        if (!this.formDirty()) this.formData.set(this.initialModel(b?.trusteePersonKeys, b?.threshold));
      });
    });
  }

  public ngOnInit(): void {
    void this.store.loadBackupKey();
  }

  protected async save(): Promise<void> {
    const d = this.formData();
    const ok = this.store.backupKey()
      ? await this.store.proposeTrusteeChange(d.trusteePersonKeys, d.threshold)
      : await this.store.setupBackupKey(d.trusteePersonKeys, d.threshold);
    if (ok) this.cancel();
  }

  private initialModel(trustees?: string[], threshold?: number): VaultTrusteesFormModel {
    return trustees ? newVaultTrusteesFormModel(trustees, threshold) : newVaultTrusteesFormModel();
  }

  protected cancel(): void {
    this.formDirty.set(false);
    const b = this.store.backupKey();
    this.formData.set(this.initialModel(b?.trusteePersonKeys, b?.threshold));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
