import { Component, computed, input, output } from '@angular/core';
import { IonButton, IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { fill } from '@okr/shared-util-core';
import { VaultI18n } from '@okr/security-vault-util';

import type { VaultLeaverHintView } from './vault.store';

/**
 * «Passwörter ändern, die X kannte» (§6.3): after a rotation the vault has new keys, but the passwords
 * the leaver saw are unchanged. Lists those entries; a tap opens one.
 */
@Component({
  selector: 'okr-vault-leaver-hint',
  standalone: true,
  imports: [SvgIconPipe, IonItem, IonIcon, IonLabel, IonButton, IonList],
  template: `
    @for (l of leavers(); track l.personKey) {
      <ion-item lines="none" color="warning">
        <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
        <ion-label class="ion-text-wrap">
          <h3>{{ l.title }}</h3>
          <p>{{ i18n().leaver_text() }}</p>
        </ion-label>
        <ion-button slot="end" fill="clear" (click)="dismiss.emit(l.personKey)">{{ i18n().leaver_dismiss() }}</ion-button>
      </ion-item>
      <ion-list lines="full">
        @for (e of l.entries; track e.key) {
          <ion-item button (click)="open.emit(e.key)">
            <ion-label>{{ e.title }}</ion-label>
          </ion-item>
        }
      </ion-list>
    }
  `,
})
export class VaultLeaverHint {
  public readonly i18n = input.required<VaultI18n>();
  public readonly hint = input<VaultLeaverHintView | undefined>(undefined);
  /** itemKey → title of the decrypted entries (entries that no longer exist are left out) */
  public readonly titles = input<Record<string, string>>({});

  /** the personKey of the leaver whose block was dismissed */
  public readonly dismiss = output<string>();
  public readonly open = output<string>();

  /** one block per leaver; entries that no longer exist (or are not decrypted) are left out, a leaver without any is hidden */
  protected readonly leavers = computed(() => {
    const t = this.titles();
    return (this.hint() ?? [])
      .map((l) => ({
        personKey: l.personKey,
        title: l.name ? fill(this.i18n().leaver_title(), { names: l.name }) : this.i18n().leaver_titleUnknown(),
        entries: l.itemKeys.filter((k) => t[k] !== undefined).map((key) => ({ key, title: t[key] })),
      }))
      .filter((l) => l.entries.length > 0);
  });
}
