import { Component, computed, input, output } from '@angular/core';
import { IonIcon, IonItem, IonItemDivider, IonLabel, IonList, IonNote } from '@ionic/angular';

import { VaultModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { VaultI18n } from '@okr/security-vault-util';

/** What the list in the middle pane shows: every item, the favourites, one vault or one category. */
export type VaultFilter = { kind: 'all' } | { kind: 'favorites' } | { kind: 'vault'; vaultKey: string } | { kind: 'tag'; tag: string };

/** Access state of a vault as the sidebar shows it (mirrors the store's VaultAccess). */
export type VaultSidebarAccess = 'loading' | 'ok' | 'pending' | 'stale' | 'broken' | 'unavailable';

/**
 * The left pane of the vault page (§10.2): Alle Einträge, Favoriten, the personal vaults, the office
 * vaults, the categories, and «Sperren». «Neuer Tresor» appears while the member has no personal vault.
 */
@Component({
  selector: 'okr-vault-sidebar',
  standalone: true,
  imports: [SvgIconPipe, IonList, IonItem, IonItemDivider, IonLabel, IonIcon, IonNote],
  template: `
    <ion-list lines="none">
      <ion-item button [detail]="false" [class.selected]="filter().kind === 'all'" (click)="filterChange.emit({ kind: 'all' })">
        <ion-icon slot="start" src="{{ 'list' | svgIcon }}" />
        <ion-label>{{ i18n().sidebar_all() }}</ion-label>
      </ion-item>
      <ion-item button [detail]="false" [class.selected]="filter().kind === 'favorites'" (click)="filterChange.emit({ kind: 'favorites' })">
        <ion-icon slot="start" src="{{ 'star' | svgIcon }}" />
        <ion-label>{{ i18n().sidebar_favorites() }}</ion-label>
      </ion-item>

      <ion-item-divider color="light"><ion-label>{{ i18n().sidebar_personal() }}</ion-label></ion-item-divider>
      @for (v of personalVaults(); track v.okey) {
        <ion-item button [detail]="false" [class.selected]="isVault(v.okey)" (click)="filterChange.emit({ kind: 'vault', vaultKey: v.okey })">
          <ion-icon slot="start" src="{{ (v.icon || 'person') | svgIcon }}" />
          <ion-label>{{ v.name }}</ion-label>
          @if (accessLabel(v.okey); as note) { <ion-note slot="end">{{ note }}</ion-note> }
        </ion-item>
      }
      @if (canCreatePersonal()) {
        <ion-item button [detail]="false" [disabled]="newVaultDisabled()" (click)="newVault.emit()">
          <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />
          <ion-label>{{ i18n().sidebar_newVault() }}</ion-label>
        </ion-item>
      }
      @if (canFinishPersonal()) {
        <ion-item button [detail]="false" [disabled]="newVaultDisabled()" (click)="finishVault.emit()">
          <ion-icon slot="start" src="{{ 'checkbox-circle' | svgIcon }}" />
          <ion-label>{{ i18n().sidebar_finishVault() }}</ion-label>
        </ion-item>
      }

      @if (officeVaults().length > 0) {
        <ion-item-divider color="light"><ion-label>{{ i18n().sidebar_offices() }}</ion-label></ion-item-divider>
        @for (v of officeVaults(); track v.okey) {
          <ion-item button [detail]="false" [class.selected]="isVault(v.okey)" (click)="filterChange.emit({ kind: 'vault', vaultKey: v.okey })">
            <ion-icon slot="start" src="{{ (v.icon || 'people') | svgIcon }}" />
            <ion-label>{{ v.name }}</ion-label>
            @if (accessLabel(v.okey); as note) { <ion-note slot="end">{{ note }}</ion-note> }
          </ion-item>
        }
      }

      @if (tags().length > 0) {
        <ion-item-divider color="light"><ion-label>{{ i18n().sidebar_categories() }}</ion-label></ion-item-divider>
        @for (t of tags(); track t) {
          <ion-item button [detail]="false" [class.selected]="isTag(t)" (click)="filterChange.emit({ kind: 'tag', tag: t })">
            <ion-icon slot="start" src="{{ 'folder' | svgIcon }}" />
            <ion-label>{{ t }}</ion-label>
          </ion-item>
        }
      }

      <ion-item-divider color="light" />
      <ion-item button [detail]="false" (click)="lock.emit()">
        <ion-icon slot="start" src="{{ 'lock-closed' | svgIcon }}" />
        <ion-label>{{ i18n().sidebar_lock() }}</ion-label>
      </ion-item>
    </ion-list>
  `,
  styles: [`
    ion-item.selected { --background: var(--ion-color-light); font-weight: 600; }
  `],
})
export class VaultSidebar {
  public readonly vaults = input<VaultModel[]>([]);
  public readonly access = input<Record<string, VaultSidebarAccess>>({});
  public readonly filter = input<VaultFilter>({ kind: 'all' });
  public readonly tags = input<string[]>([]);
  /** «Neuer Tresor» for the member's personal vault, while there is none */
  public readonly canCreatePersonal = input(false);
  /** while a vault is being created, and until the vault list has arrived after the unlock */
  public readonly newVaultDisabled = input(false);
  /** «Tresor fertig einrichten» for a personal vault whose setup did not finish */
  public readonly canFinishPersonal = input(false);
  public readonly i18n = input.required<VaultI18n>();

  public readonly filterChange = output<VaultFilter>();
  public readonly newVault = output<void>();
  public readonly finishVault = output<void>();
  public readonly lock = output<void>();

  protected readonly personalVaults = computed(() => this.vaults().filter((v) => v.ownerKind === 'person'));
  protected readonly officeVaults = computed(() => this.vaults().filter((v) => v.ownerKind !== 'person'));

  protected isVault(vaultKey: string): boolean {
    const f = this.filter();
    return f.kind === 'vault' && f.vaultKey === vaultKey;
  }

  protected isTag(tag: string): boolean {
    const f = this.filter();
    return f.kind === 'tag' && f.tag === tag;
  }

  /** a short note for a vault that cannot show its items right now */
  protected accessLabel(vaultKey: string): string {
    const i = this.i18n();
    switch (this.access()[vaultKey]) {
      case 'loading': return i.access_loading();
      case 'pending': return i.access_pending();
      case 'stale': return i.access_stale();
      case 'broken': return i.access_broken();
      case 'unavailable': return i.access_unavailable();
      default: return '';
    }
  }
}
