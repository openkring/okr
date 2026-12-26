import { Component, input, output } from '@angular/core';
import { IonButton, IonButtons, IonIcon, IonItem, IonLabel, IonList, IonNote, IonToolbar } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Searchbar } from '@okr/shared-ui';
import { VaultI18n, VaultItemType } from '@okr/security-vault-util';

/** One row of the item list; built by the page from the decrypted items (no secrets beyond the title). */
export interface VaultListEntry {
  key: string;
  state: 'ok' | 'stale' | 'broken';
  title: string;
  /** e.g. the user name of a login, the card holder; never a concealed value */
  subtitle: string;
  type?: VaultItemType;
  favorite: boolean;
}

/** icon per item type */
export const VAULT_TYPE_ICONS: Record<VaultItemType, string> = {
  login: 'login',
  note: 'note',
  creditCard: 'card',
  identity: 'id-card',
  apiCredentials: 'code',
  document: 'document',
};

/** The middle pane: search, «+ Neu» and the items of the current filter. */
@Component({
  selector: 'okr-vault-item-list',
  standalone: true,
  imports: [SvgIconPipe, EmptyList, Searchbar, IonToolbar, IonButtons, IonButton, IonIcon, IonList, IonItem, IonLabel, IonNote],
  styles: [`
    ion-item.selected { --background: var(--ion-color-light); }
    ion-item.broken ion-label { color: var(--ion-color-medium); }
  `],
  template: `
    <ion-toolbar color="light">
      <okr-searchbar [searchTerm]="search()" [placeholder]="i18n().list_search()" [debounce]="150"
        (ionInput)="onSearch($event)" />
      @if (canAdd()) {
        <ion-buttons slot="end">
          <ion-button fill="solid" color="primary" (click)="add.emit()">
            <ion-icon slot="start" src="{{ 'add' | svgIcon }}" />
            {{ i18n().list_new() }}
          </ion-button>
        </ion-buttons>
      }
    </ion-toolbar>
    @if (entries().length === 0) {
      <okr-empty-list [message]="search() ? i18n().list_noMatch() : i18n().list_empty()" />
    } @else {
      <ion-list lines="inset">
        @for (e of entries(); track e.key) {
          <ion-item button [detail]="false" [class.selected]="e.key === selectedKey()" [class.broken]="e.state !== 'ok'" (click)="selected.emit(e.key)">
            <ion-icon slot="start" src="{{ iconOf(e) | svgIcon }}" />
            <ion-label>
              @switch (e.state) {
                @case ('stale') { <h2>{{ i18n().item_stale() }}</h2> }
                @case ('broken') { <h2>{{ i18n().item_broken() }}</h2> }
                @default {
                  <h2>{{ e.title }}</h2>
                  @if (e.subtitle) { <p>{{ e.subtitle }}</p> }
                }
              }
            </ion-label>
            @if (e.favorite) {
              <ion-note slot="end"><ion-icon src="{{ 'star' | svgIcon }}" /></ion-note>
            }
          </ion-item>
        }
      </ion-list>
    }
  `,
})
export class VaultItemList {
  public readonly entries = input<VaultListEntry[]>([]);
  public readonly selectedKey = input<string | undefined>(undefined);
  public readonly search = input('');
  /** «+ Neu» shows when there is a vault to add to */
  public readonly canAdd = input(true);
  public readonly i18n = input.required<VaultI18n>();

  public readonly searchChange = output<string>();
  public readonly selected = output<string>();
  public readonly add = output<void>();

  protected onSearch(event: Event): void {
    this.searchChange.emit((event as CustomEvent).detail.value ?? '');
  }

  protected iconOf(e: VaultListEntry): string {
    if (e.state === 'broken') return 'warning';
    if (e.state === 'stale') return 'sync';
    return e.type ? VAULT_TYPE_ICONS[e.type] : 'lock-closed';
  }
}
