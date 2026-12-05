import { Component, computed, input } from '@angular/core';
import { IonItem, IonLabel, IonProgressBar } from '@ionic/angular';

import { fill } from '@okr/shared-util-core';
import { VaultI18n } from '@okr/security-vault-util';

import type { VaultRotationProgress } from './vault.store';

/** The progress line of a key rotation this device runs (§6.3, §15.6): reading → saving the new keys → re-encrypting the entries in batches. */
@Component({
  selector: 'okr-vault-rotation',
  standalone: true,
  imports: [IonItem, IonLabel, IonProgressBar],
  template: `
    @if (progress(); as p) {
      <ion-item lines="none" color="light">
        <ion-label class="ion-text-wrap">{{ text() }}</ion-label>
      </ion-item>
      <ion-progress-bar type="indeterminate" />
    }
  `,
})
export class VaultRotation {
  public readonly i18n = input.required<VaultI18n>();
  public readonly progress = input<VaultRotationProgress | undefined>(undefined);

  protected readonly text = computed(() => {
    const p = this.progress();
    const i = this.i18n();
    if (!p) return '';
    if (p.phase === 'reading') return i.rotation_reading();
    if (p.phase === 'reencrypting') return fill(i.rotation_reencrypting(), { done: p.done, total: p.total });
    return i.rotation_writing();
  });
}
