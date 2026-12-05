import { Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { IonButton, IonButtons, IonContent, IonIcon, IonItem, IonLabel, IonToolbar, ToastController } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorBanner, Header } from '@okr/shared-ui';
import { convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';
import { newVaultItemFormModel, VaultItemPayload, VaultItemType } from '@okr/security-vault-util';
import { VaultFilter, VaultItemList, VaultListEntry, VaultSidebar } from '@okr/security-vault-ui';

import { VaultItemDetail } from './vault-item-detail';
import { VaultItemEditModal } from './vault-item-edit.modal';
import { VaultLeaverHint } from './vault-leaver-hint';
import { VaultLock } from './vault-lock';
import { VaultPendingBanner } from './vault-pending-banner';
import { VaultRotation } from './vault-rotation';
import { VaultTypePickerModal } from './vault-type-picker.modal';
import { VaultStore } from './vault.store';

/** below this width the three panes become a drill-down: sidebar → list → detail */
const NARROW_QUERY = '(max-width: 767.98px)';

interface Banner {
  key: string;
  icon: string;
  color: 'warning' | 'medium' | 'danger';
  text: string;
}

/**
 * The vault (§10.2): sidebar · item list · detail, a drill-down on narrow screens. While the vault is
 * locked (or not set up yet) it shows the lock screen. Routes `/vault`, `/vault/:vaultKey`,
 * `/vault/:vaultKey/:itemKey` (the params preselect a vault and an item).
 */
@Component({
  selector: 'okr-vault-page',
  standalone: true,
  imports: [SvgIconPipe, Header, ErrorBanner, VaultLock, VaultPendingBanner, VaultRotation, VaultLeaverHint, VaultSidebar, VaultItemList, VaultItemDetail, IonContent, IonToolbar, IonButtons, IonButton, IonIcon, IonItem, IonLabel],
  styles: [`
    .panes { display: grid; grid-template-columns: 260px minmax(260px, 360px) 1fr; height: 100%; }
    .pane { overflow-y: auto; min-height: 0; }
    .sidebar { border-right: 1px solid var(--ion-color-light-shade); }
    .list { border-right: 1px solid var(--ion-color-light-shade); }
    .narrow-only { display: none; }
    @media (max-width: 767.98px) {
      .panes { display: block; }
      .pane { display: none; height: 100%; }
      .panes[data-pane='sidebar'] .sidebar, .panes[data-pane='list'] .list, .panes[data-pane='detail'] .detail { display: block; }
      .narrow-only { display: block; }
      .sidebar, .list { border-right: 0; }
    }
    .unlocked { display: flex; flex-direction: column; height: 100%; }
    .unlocked .panes { flex: 1; min-height: 0; }
  `],
  template: `
    @let i18n = store.i18n;
    <okr-header [i18n]="{ title: i18n.title() }" />
    <ion-content [scrollY]="!store.isUnlocked()">
      @if (!store.isUnlocked()) {
        <okr-vault-lock [setupUrl]="setupUrl()" />
      } @else {
        <div class="unlocked">
          <okr-error-banner [message]="store.lastErrorText()" (dismiss)="store.clearError()" />
          @if (store.unfinishedPersonalVault()) {
            <ion-item lines="none" color="warning">
              <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
              <ion-label class="ion-text-wrap">{{ i18n.banner_unfinished() }}</ion-label>
              <ion-button slot="end" (click)="finishPersonalVault()" [disabled]="store.isBusy()">{{ i18n.sidebar_finishVault() }}</ion-button>
            </ion-item>
          }
          @for (r of rotations(); track r.vaultKey) {
            <okr-vault-rotation [i18n]="i18n" [progress]="r.progress" />
          }
          @for (h of leaverHints(); track h.vaultKey) {
            <okr-vault-leaver-hint [i18n]="i18n" [hint]="h.hint" [titles]="titles()"
              (dismiss)="store.dismissLeaver(h.vaultKey, $event)" (open)="openItem(h.vaultKey, $event)" />
          }
          @for (p of pendingBanners(); track p.vaultKey) {
            <okr-vault-pending-banner [i18n]="i18n" [vaultName]="p.name" [pending]="p.pending" [busy]="store.isBusy()"
              (confirm)="store.openConfirmMember(p.vaultKey, $event)" />
          }
          @if (store.trusteeChangeToComplete(); as c) {
            <ion-item lines="none" color="warning">
              <ion-icon slot="start" src="{{ 'people' | svgIcon }}" />
              <ion-label class="ion-text-wrap">{{ i18n.change_completeBanner() }}</ion-label>
              <ion-button slot="end" (click)="store.completeTrusteeChange(c.okey)" [disabled]="store.isBusy()">{{ i18n.change_complete() }}</ion-button>
            </ion-item>
          }
          @for (r of store.recoveryBanners(); track r.requestKey) {
            <ion-item lines="none" color="warning">
              <ion-icon slot="start" src="{{ 'shield' | svgIcon }}" />
              <ion-label class="ion-text-wrap"><strong>{{ r.vaultName }}</strong> · {{ r.text }}</ion-label>
            </ion-item>
          }
          @for (b of banners(); track b.key) {
            <ion-item lines="none" [color]="b.color">
              <ion-icon slot="start" src="{{ b.icon | svgIcon }}" />
              <ion-label class="ion-text-wrap">{{ b.text }}</ion-label>
            </ion-item>
          }
          <div class="panes" [attr.data-pane]="pane()">
            <aside class="pane sidebar">
              <okr-vault-sidebar [vaults]="store.vaults()" [access]="store.vaultAccess()" [filter]="filter()" [tags]="tags()"
                [canCreatePersonal]="!store.personalVault()" [newVaultDisabled]="store.isBusy() || !store.vaultsLoaded()" [canFinishPersonal]="!!store.unfinishedPersonalVault()" [i18n]="i18n"
                (filterChange)="setFilter($event)" (newVault)="createPersonalVault()" (finishVault)="finishPersonalVault()" (lock)="store.lock()" />
            </aside>
            <section class="pane list">
              <ion-toolbar class="narrow-only" color="light">
                <ion-buttons slot="start">
                  <ion-button (click)="mobilePane.set('sidebar')" [attr.aria-label]="i18n.back()">
                    <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" />
                  </ion-button>
                </ion-buttons>
                <ion-label>{{ filterLabel() }}</ion-label>
              </ion-toolbar>
              <okr-vault-item-list [entries]="entries()" [selectedKey]="store.selectedItemKey()" [search]="store.search()"
                [canAdd]="!!targetVaultKey()" [i18n]="i18n"
                (searchChange)="store.setSearch($event)" (selected)="store.selectItem($event)" (add)="add()" />
            </section>
            <section class="pane detail">
              <okr-vault-item-detail [itemKey]="store.selectedItemKey()" [showBack]="isNarrow()" (back)="store.selectItem(undefined)" />
            </section>
          </div>
        </div>
      }
    </ion-content>
  `,
})
export class VaultPage {
  protected readonly store = inject(VaultStore);
  private readonly toastController = inject(ToastController);

  // route params (withComponentInputBinding); undefined when the route has none
  public readonly vaultKey = input<string | undefined>(undefined);
  public readonly itemKey = input<string | undefined>(undefined);
  public readonly setupUrl = input('/vault/setup');

  protected readonly filter = signal<VaultFilter>({ kind: 'all' });
  /** narrow screens: which pane shows while no item is open */
  protected readonly mobilePane = signal<'sidebar' | 'list'>('list');
  protected readonly isNarrow = signal(false);
  protected readonly pane = computed(() => (this.store.selectedItemKey() ? 'detail' : this.mobilePane()));

  constructor() {
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia(NARROW_QUERY);
      this.isNarrow.set(mq.matches);
      const onChange = (e: MediaQueryListEvent) => this.isNarrow.set(e.matches);
      mq.addEventListener('change', onChange);
      inject(DestroyRef).onDestroy(() => mq.removeEventListener('change', onChange));
    }
    // §15.1: the backup key's trust decides the office vaults' warning; read once per unlock
    effect(() => {
      if (this.store.isUnlocked()) untracked(() => void this.store.loadBackupKey());
    });
    // the route preselects a vault and an item
    effect(() => {
      const vk = this.vaultKey();
      const ik = this.itemKey();
      untracked(() => {
        if (vk) this.setFilter({ kind: 'vault', vaultKey: vk });
        if (ik) this.store.selectItem(ik);
      });
    });
  }

  private readonly payloads = computed(() => {
    const out = new Map<string, VaultItemPayload>();
    for (const [k, v] of this.store.items()) if (v && typeof v !== 'string') out.set(k, v);
    return out;
  });

  protected readonly tags = computed(() => [...new Set([...this.payloads().values()].flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b)));

  protected readonly entries = computed<VaultListEntry[]>(() => {
    const f = this.filter();
    const items = this.store.items();
    const rows: VaultListEntry[] = [];
    for (const key of this.store.visibleItemKeys()) {
      const v = items.get(key);
      if (v === undefined) continue;
      if (typeof v === 'string') {
        if (f.kind === 'all' || f.kind === 'vault') rows.push({ key, state: v, title: '', subtitle: '', favorite: false });
        continue;
      }
      if (f.kind === 'favorites' && !v.favorite) continue;
      if (f.kind === 'tag' && !v.tags.includes(f.tag)) continue;
      const subtitle = v.fields?.['username'] || v.fields?.['cardholder'] || v.fields?.['name'] || v.fields?.['service'] || v.file?.name || '';
      rows.push({ key, state: 'ok', title: v.title, subtitle, type: v.type, favorite: v.favorite });
    }
    return rows.sort((a, b) => (a.state === 'ok' ? 0 : 1) - (b.state === 'ok' ? 0 : 1) || a.title.localeCompare(b.title));
  });

  protected readonly filterLabel = computed(() => {
    const f = this.filter();
    const i = this.store.i18n;
    switch (f.kind) {
      case 'favorites': return i.sidebar_favorites();
      case 'tag': return f.tag;
      case 'vault': return this.store.vaults().find((v) => v.okey === f.vaultKey)?.name ?? '';
      default: return i.sidebar_all();
    }
  });

  /** the vault a new item goes to: the one shown, else the personal vault, else the first open one */
  protected readonly targetVaultKey = computed(() => {
    const f = this.filter();
    const access = this.store.vaultAccess();
    if (f.kind === 'vault') return access[f.vaultKey] === 'ok' ? f.vaultKey : undefined;
    const personal = this.store.personalVault();
    if (personal && access[personal.okey] === 'ok') return personal.okey;
    return this.store.vaults().find((v) => access[v.okey] === 'ok')?.okey;
  });

  /** the vault in focus: the one shown, else the one of the open item */
  private readonly focusVault = computed(() => {
    const f = this.filter();
    const ik = this.store.selectedItemKey();
    const vk = f.kind === 'vault' ? f.vaultKey : ik ? this.store.itemMeta()[ik]?.vaultKey : undefined;
    return vk ? this.store.vaults().find((v) => v.okey === vk) : undefined;
  });

  protected readonly banners = computed<Banner[]>(() => {
    const v = this.focusVault();
    if (!v) return [];
    const i = this.store.i18n;
    const out: Banner[] = [];
    // an unfinished personal vault has its own banner with the action above
    if (this.store.vaultAccess()[v.okey] === 'pending' && v.okey !== this.store.unfinishedPersonalVault()?.okey) out.push({ key: 'pending', icon: 'timer', color: 'medium', text: i.banner_pending() });
    if (v.needsRotation && !this.store.rotation()[v.okey]) out.push({ key: 'rotation', icon: 'sync', color: 'medium', text: i.banner_rotation() });
    // §7.1: only a shared (office) vault warns about a missing backup key; a personal vault has the kit.
    // §15.1: a backup key whose dealer signature does not verify counts as none — only support can repair it.
    if (v.ownerKind !== 'person') {
      if (this.store.backupInvalid()) out.push({ key: 'backupInvalid', icon: 'warning', color: 'danger', text: i.backup_invalid() });
      else if (!v.hasRecoveryShare) out.push({ key: 'noBackup', icon: 'warning', color: 'warning', text: i.banner_noBackup() });
    }
    if (v.handoverFrom && v.handoverUntil) {
      const date = convertDateFormatToString(v.handoverUntil, DateFormat.StoreDate, DateFormat.ViewDate, false);
      out.push({ key: 'handover', icon: 'people', color: 'medium', text: fill(i.banner_handover(), { date }) });
    }
    return out;
  });

  private readonly vaultName = (vaultKey: string) => this.store.vaults().find((v) => v.okey === vaultKey)?.name ?? '';

  /** R25: for every vault I can open, the members waiting for access */
  protected readonly pendingBanners = computed(() => {
    const access = this.store.vaultAccess();
    return Object.entries(this.store.pending())
      .filter(([vk, list]) => list.length > 0 && access[vk] === 'ok')
      .map(([vaultKey, pending]) => ({ vaultKey, name: this.vaultName(vaultKey), pending }));
  });

  protected readonly rotations = computed(() => Object.entries(this.store.rotation()).map(([vaultKey, progress]) => ({ vaultKey, progress })));

  protected readonly leaverHints = computed(() => Object.entries(this.store.leaverHints()).map(([vaultKey, hint]) => ({ vaultKey, hint })));

  protected readonly titles = computed(() => Object.fromEntries([...this.payloads()].map(([k, p]) => [k, p.title])));

  protected openItem(vaultKey: string, itemKey: string): void {
    this.setFilter({ kind: 'vault', vaultKey });
    this.store.selectItem(itemKey);
  }

  protected setFilter(f: VaultFilter): void {
    this.filter.set(f);
    this.store.selectVault(f.kind === 'vault' ? f.vaultKey : undefined);
    this.mobilePane.set('list');
  }

  /** «+ Neu»: type picker, then the edit modal for an empty item of that type */
  protected async add(): Promise<void> {
    const vk = this.targetVaultKey();
    if (!vk) return;
    const picked = await this.store.presentVaultModal<VaultItemType>({ component: VaultTypePickerModal });
    if (picked.role !== 'confirm' || !picked.data) return;
    const key = await this.store.editItem(vk, undefined, VaultItemEditModal, newVaultItemFormModel(picked.data));
    if (key) this.store.selectItem(key);
  }

  /** «Tresor fertig einrichten»: finishes a personal vault whose first setup failed */
  protected async finishPersonalVault(): Promise<void> {
    const key = await this.store.finishPersonalVault();
    if (!key) return;
    const toast = await this.toastController.create({ message: this.store.i18n.vault_finished(), duration: 3000, position: 'bottom' });
    await toast.present();
  }

  /** «Neuer Tresor» in the sidebar: the member's personal vault */
  protected async createPersonalVault(): Promise<void> {
    const personKey = this.store.appStore.currentUser()?.personKey ?? '';
    const key = await this.store.createVault({ ownerKind: 'person', ownerKey: personKey, name: this.store.i18n.vault_personalName() });
    if (!key) return;
    const toast = await this.toastController.create({ message: this.store.i18n.vault_created(), duration: 3000, position: 'bottom' });
    await toast.present();
  }
}
