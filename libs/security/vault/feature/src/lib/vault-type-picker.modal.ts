import { Component, computed, inject } from '@angular/core';
import { IonCol, IonContent, IonGrid, IonIcon, IonLabel, IonRippleEffect, IonRow, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { VAULT_I18N_KEYS, VaultI18n, VaultItemType } from '@okr/security-vault-util';
import { VAULT_TYPE_ICONS } from '@okr/security-vault-ui';

const TYPES: VaultItemType[] = ['login', 'note', 'creditCard', 'identity', 'apiCredentials', 'document'];

/** «Was möchtest du ablegen?» — six tiles; a tap dismisses with the item type and role 'confirm'. */
@Component({
  selector: 'okr-vault-type-picker-modal',
  standalone: true,
  imports: [SvgIconPipe, Header, IonContent, IonGrid, IonRow, IonCol, IonIcon, IonLabel, IonRippleEffect],
  styles: [`
    .tile {
      position: relative; overflow: hidden; cursor: pointer;
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
      min-height: 110px; border: 1px solid var(--ion-color-light-shade); border-radius: 12px;
      background: var(--ion-background-color); color: var(--ion-text-color); width: 100%; font: inherit;
    }
    .tile:focus-visible { outline: 2px solid var(--ion-color-primary); }
    .tile ion-icon { font-size: 36px; color: var(--ion-color-primary); }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.type_pickerTitle() }" [isModal]="true" />
    <ion-content class="ion-padding">
      <ion-grid>
        <ion-row>
          @for (t of tiles(); track t.type) {
            <ion-col size="6" size-md="4">
              <button type="button" class="tile ion-activatable" (click)="pick(t.type)">
                <ion-icon src="{{ t.icon | svgIcon }}" aria-hidden="true" />
                <ion-label>{{ t.label }}</ion-label>
                <ion-ripple-effect />
              </button>
            </ion-col>
          }
        </ion-row>
      </ion-grid>
    </ion-content>
  `,
})
export class VaultTypePickerModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the page opens this modal through the store
  protected readonly i18n = inject(I18nService).translateAll(VAULT_I18N_KEYS) as VaultI18n;

  protected readonly tiles = computed(() => {
    const labels = this.i18n as unknown as Record<string, () => string>;
    return TYPES.map((type) => ({ type, icon: VAULT_TYPE_ICONS[type], label: labels[`type_${type}`]() }));
  });

  protected async pick(type: VaultItemType): Promise<void> {
    await dismissOverlay(this.modalController, type, 'confirm');
  }
}
