import { Component, computed, inject } from '@angular/core';
import { IonItem, IonNote, IonSelect, IonSelectOption } from '@ionic/angular';

import { fill } from '@okr/shared-util-core';
import { VAULT_AUTO_LOCK_MAX_MINUTES, VAULT_AUTO_LOCK_MIN_MINUTES } from '@okr/security-vault-util';

import { VaultStore } from './vault.store';

const CHOICES = [1, 2, 5, 10, 15, 30, 60].filter((m) => m >= VAULT_AUTO_LOCK_MIN_MINUTES && m <= VAULT_AUTO_LOCK_MAX_MINUTES);

/**
 * «Tresor automatisch sperren nach …» — the auto-lock time, applied at once and remembered per person on
 * this device (localStorage; UserModel has no settings map). Placed in Profil › Sicherheit (Task 14).
 */
@Component({
  selector: 'okr-vault-auto-lock',
  standalone: true,
  imports: [IonItem, IonSelect, IonSelectOption, IonNote],
  template: `
    <ion-item lines="none">
      <ion-select [label]="store.i18n.autoLock_label()" labelPlacement="floating" interface="popover"
        [value]="store.autoLockMinutes()" (ionChange)="store.setAutoLockMinutes($event.detail.value)">
        @for (c of choices(); track c.minutes) {
          <ion-select-option [value]="c.minutes">{{ c.label }}</ion-select-option>
        }
      </ion-select>
    </ion-item>
    <ion-item lines="none">
      <ion-note>{{ store.i18n.autoLock_helper() }}</ion-note>
    </ion-item>
  `,
})
export class VaultAutoLock {
  protected readonly store = inject(VaultStore);

  protected readonly choices = computed(() => {
    const current = this.store.autoLockMinutes();
    const minutes = CHOICES.includes(current) ? CHOICES : [...CHOICES, current].sort((a, b) => a - b);
    return minutes.map((m) => ({ minutes: m, label: fill(this.store.i18n.autoLock_minutes(), { n: m }) }));
  });
}
