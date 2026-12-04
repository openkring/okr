import { Component, inject } from '@angular/core';
import { IonContent } from '@ionic/angular';

import { ErrorBanner, Header } from '@okr/shared-ui';

import { VaultLock } from './vault-lock';
import { VaultRecoveryList } from './vault-recovery-list';
import { VaultStore } from './vault.store';

/**
 * «Wiederherstellungen» (§7.2) for every trustee, admin or not: `/vault/trustees` is admin-only, so a
 * trustee reaches the recovery list here (linked from Profil › Sicherheit › Tresor, shown to trustees
 * only). The list itself shows nothing to anyone who is no trustee. Needs an unlocked vault.
 */
@Component({
  selector: 'okr-vault-recovery-page',
  standalone: true,
  imports: [Header, ErrorBanner, VaultLock, VaultRecoveryList, IonContent],
  template: `
    <okr-header [i18n]="{ title: store.i18n.recovery_listTitle() }" />
    <ion-content>
      @if (!store.isUnlocked()) {
        <okr-vault-lock [setupUrl]="setupUrl" />
      } @else {
        <okr-error-banner [message]="store.lastErrorText()" (dismiss)="store.clearError()" />
        <okr-vault-recovery-list />
      }
    </ion-content>
  `,
})
export class VaultRecoveryPage {
  protected readonly store = inject(VaultStore);
  protected readonly setupUrl = '/vault/setup';
}
