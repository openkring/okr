import { Component, computed, inject, OnInit, signal } from '@angular/core';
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
 * device is the dealer); with one it shows who the trustees are and the recoveries (trustees).
 * Changing the trustees is not offered (R29). The vault must be unlocked: the dealer signs every trustee part.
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
    @if (store.isUnlocked() && store.backupKeyLoaded() && !store.backupKey() && showConfirmation()) {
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
          @if (store.backupKey()) {
            <okr-vault-trustee-change />
            <okr-vault-recovery-list />
          } @else if (showForm()) {
            <okr-vault-trustees-form [formData]="formData()" (formDataChange)="formData.set($event)" [i18n]="i18n"
              [candidates]="candidates()" [readOnly]="store.isBusy()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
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
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.store.i18n.cancel(),
    save: this.store.i18n.trustees_save(),
  }) as ChangeConfirmationI18n);

  public ngOnInit(): void {
    void this.store.loadBackupKey();
  }

  protected async save(): Promise<void> {
    const d = this.formData();
    if (await this.store.setupBackupKey(d.trusteePersonKeys, d.threshold)) this.cancel();
  }

  protected cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newVaultTrusteesFormModel());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
