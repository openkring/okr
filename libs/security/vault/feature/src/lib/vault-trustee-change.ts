import { Component, computed, inject, signal } from '@angular/core';
import { IonItem, IonLabel, IonNote } from '@ionic/angular';

import { ChangeConfirmation, ChangeConfirmationI18n, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { DateFormat, fill, getTodayStr } from '@okr/shared-util-core';
import { newVaultTrusteesFormModel, recoveryIsOpen, VaultTrusteesFormModel } from '@okr/security-vault-util';
import { VaultTrusteesForm } from '@okr/security-vault-ui';

import { VaultStore } from './vault.store';

/**
 * «Treuhänder ändern» (§7.3): a new trustee list and threshold. The old backup key is rebuilt from one of
 * my open recovery requests that enough other trustees approved (the source request); every vault's
 * recovery share then moves to the new key (`replaceBackupKey`, R18). Shown to trustees only.
 */
@Component({
  selector: 'okr-vault-trustee-change',
  standalone: true,
  imports: [ChangeConfirmation, StringSelect, VaultTrusteesForm, IonItem, IonLabel, IonNote],
  template: `
    @let i18n = store.i18n;
    @if (isTrustee()) {
      <ion-item lines="none">
        <ion-label class="ion-text-wrap">
          <h2>{{ i18n.trustees_changeTitle() }}</h2>
          <p>{{ i18n.trustees_changeIntro() }}</p>
        </ion-label>
      </ion-item>
      @if (sources().length === 0) {
        <ion-item lines="none">
          <ion-note>{{ i18n.trustees_changeNoSource() }}</ion-note>
        </ion-item>
      } @else {
        @if (showConfirmation()) {
          <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
        }
        <okr-string-select [i18n]="sourceI18n()" [selectedString]="sourceKey()" (selectedStringChange)="sourceKey.set($event)"
          [stringList]="sourceKeys()" [labels]="sourceLabels()" [readOnly]="false" />
        @if (showForm()) {
          <okr-vault-trustees-form [formData]="formData()" (formDataChange)="formData.set($event)" [i18n]="i18n"
            [candidates]="candidates()" [readOnly]="store.isBusy()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
        }
      }
    }
  `,
})
export class VaultTrusteeChange {
  protected readonly store = inject(VaultStore);

  private readonly me = computed(() => this.store.appStore.currentUser()?.personKey ?? '');
  protected readonly isTrustee = computed(() => !!this.store.backupKey()?.trusteePersonKeys.includes(this.me()));
  protected readonly candidates = computed(() => this.store.appStore.allPersons().map((p) => ({ key: p.okey, name: `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() || p.okey })));

  /** my open requests with enough approvals: each can hand over the old key's parts */
  protected readonly sources = computed(() => {
    const me = this.me();
    const t = this.store.backupKey()?.threshold ?? 0;
    const now = getTodayStr(DateFormat.StoreDateTime);
    return this.store.trusteeRecoveries().filter((r) => r.requestedBy === me && recoveryIsOpen(r, now) && this.store.approvalCount(r) >= t - 1);
  });
  protected readonly sourceKeys = computed(() => this.sources().map((r) => r.okey));
  protected readonly sourceLabels = computed(() => {
    const vaults = this.store.tenantVaults();
    return this.sources().map((r) => fill(this.store.i18n.recovery_line(), {
      vault: vaults.find((v) => v.okey === r.vaultKey)?.name ?? r.vaultKey,
      target: this.store.personName(r.targetPersonKey),
      requester: this.store.personName(r.requestedBy),
    }));
  });
  protected readonly sourceKey = signal('');
  protected readonly sourceI18n = computed(() => ({ name: 'source', label: this.store.i18n.recovery_listTitle() }) as StringSelectI18n);

  protected readonly formData = signal<VaultTrusteesFormModel>(this.initial());
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty() && !!this.sourceKey());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.store.i18n.cancel(),
    save: this.store.i18n.trustees_changeSave(),
  }) as ChangeConfirmationI18n);

  private initial(): VaultTrusteesFormModel {
    const b = this.store.backupKey();
    return newVaultTrusteesFormModel(b?.trusteePersonKeys ?? [], b?.threshold);
  }

  protected async save(): Promise<void> {
    const d = this.formData();
    if (await this.store.changeTrustees(d.trusteePersonKeys, d.threshold, this.sourceKey())) {
      this.sourceKey.set('');
      this.cancel();
    }
  }

  protected cancel(): void {
    this.formDirty.set(false);
    this.formData.set(this.initial());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
