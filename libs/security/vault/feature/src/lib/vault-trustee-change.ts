import { Component, computed, inject } from '@angular/core';
import { IonItem, IonLabel } from '@ionic/angular';

import { fill } from '@okr/shared-util-core';

import { VaultStore } from './vault.store';

/**
 * The current trustees and threshold (§7.3), read only. Changing the trustees is not offered here (R29): it
 * needs a dedicated ceremony that is still to be specified; its core is `replaceBackupKeyFromParts`.
 */
@Component({
  selector: 'okr-vault-trustee-change',
  standalone: true,
  imports: [IonItem, IonLabel],
  template: `
    @if (store.backupKey()) {
      <ion-item lines="none">
        <ion-label class="ion-text-wrap">
          <h3>{{ current() }}</h3>
          <p>{{ trusteeNames() }}</p>
        </ion-label>
      </ion-item>
    }
  `,
})
export class VaultTrusteeChange {
  protected readonly store = inject(VaultStore);

  protected readonly current = computed(() => {
    const b = this.store.backupKey();
    return b ? fill(this.store.i18n.trustees_current(), { t: String(b.threshold), n: String(b.trusteePersonKeys.length) }) : '';
  });
  protected readonly trusteeNames = computed(() => (this.store.backupKey()?.trusteePersonKeys ?? []).map((k) => this.store.personName(k)).join(', '));
}
