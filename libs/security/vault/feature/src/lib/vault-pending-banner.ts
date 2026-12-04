import { Component, computed, input, output, signal } from '@angular/core';
import { IonButton, IonIcon, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { fill } from '@okr/shared-util-core';
import { VaultI18n } from '@okr/security-vault-util';

import type { VaultPendingView } from './vault.store';

/**
 * «Andere warten auf Zugang» (R25, §6.2): shown to a member who can open the vault, with the persons
 * waiting and a «Bestätigen» per person. A person without account keys cannot be confirmed yet.
 */
@Component({
  selector: 'okr-vault-pending-banner',
  standalone: true,
  imports: [SvgIconPipe, IonItem, IonIcon, IonLabel, IonButton, IonList, IonNote],
  template: `
    @if (pending().length) {
      <ion-item lines="none" color="tertiary">
        <ion-icon slot="start" src="{{ 'people' | svgIcon }}" />
        <ion-label class="ion-text-wrap">{{ text() }}</ion-label>
        <ion-button slot="end" fill="clear" color="light" (click)="expanded.set(!expanded())">
          {{ expanded() ? i18n().pending_hide() : i18n().pending_show() }}
        </ion-button>
      </ion-item>
      @if (expanded()) {
        <ion-list lines="full">
          @for (p of pending(); track p.personKey) {
            <ion-item>
              @if (p.needsFingerprint) {
                <ion-icon slot="start" color="danger" src="{{ 'warning' | svgIcon }}" />
              } @else {
                <ion-icon slot="start" src="{{ 'person' | svgIcon }}" />
              }
              <ion-label class="ion-text-wrap">
                <h3>{{ p.name }}</h3>
                @if (!p.hasKeys) {
                  <ion-note>{{ i18n().pending_noKeys() }}</ion-note>
                } @else if (p.needsFingerprint) {
                  <ion-note color="danger">{{ i18n().pending_newKeys() }}</ion-note>
                }
              </ion-label>
              <ion-button slot="end" [disabled]="!p.hasKeys || busy()" (click)="confirm.emit(p.personKey)">{{ i18n().pending_confirm() }}</ion-button>
            </ion-item>
          }
        </ion-list>
      }
    }
  `,
})
export class VaultPendingBanner {
  public readonly i18n = input.required<VaultI18n>();
  public readonly vaultName = input('');
  public readonly pending = input<VaultPendingView[]>([]);
  public readonly busy = input(false);

  public readonly confirm = output<string>();

  protected readonly expanded = signal(false);
  protected readonly text = computed(() => {
    const n = this.pending().length;
    const vault = this.vaultName();
    return n === 1 ? fill(this.i18n().pending_bannerOne(), { vault }) : fill(this.i18n().pending_bannerMany(), { count: n, vault });
  });
}
