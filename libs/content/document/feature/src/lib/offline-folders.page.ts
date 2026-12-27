import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import {
  AlertController, IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonListHeader, IonNote, IonSpinner, IonToggle, ModalController,
} from '@ionic/angular';
import { combineLatest, map, of } from 'rxjs';

import { SvgIconPipe } from '@okr/shared-pipes';
import { AppStore } from '@okr/shared-feature';
import { EmptyList, Header } from '@okr/shared-ui';
import { I18nService } from '@okr/shared-i18n';
import { confirm, notify, resourceParams } from '@okr/shared-util-angular';
import { fileSizeUnit, fill, hasRole } from '@okr/shared-util-core';
import { MenuService } from '@okr/cms-menu-data-access';
import { expandMenuTokens, resolveMenuLabelKey } from '@okr/cms-menu-util';
import { OfflineFolderService, OfflinePagesService } from '@okr/content-document-data-access';
import { DOCUMENT_I18N_KEYS, formatOfflineSyncedAt, offlineMenuCandidates, offlineMenuSize } from '@okr/content-document-util';

/** One row of the «Offline gespeichert» page. */
interface OfflineFolderRow {
  key: string;
  name: string;
  files: number;
  size: string;
  syncedAt: string;
}

/** One menu of the «Seiten» area: saved on this device, or offered. */
interface OfflineMenuRow {
  name: string;
  /** the menu item's label as stored: plain text or an i18n key */
  labelKey: string;
  /** the name the menu shows, in the current language */
  label: string;
  saved: boolean;
  pages: number;
  images: number;
  stored: number;
  size: string;
  syncedAt: string;
}

/**
 * «Offline gespeichert» (spec 1.237 §3, 1.247): the menus whose pages and the folders whose documents this user keeps
 * on this device, with refresh, remove, remove all and the mobile-data switch. Read-only display, so no form and no modal.
 */
@Component({
  selector: 'okr-offline-folders-page',
  standalone: true,
  imports: [
    SvgIconPipe, EmptyList, Header,
    IonContent, IonList, IonListHeader, IonItem, IonLabel, IonNote, IonButton, IonIcon, IonSpinner, IonToggle,
  ],
  template: `
    <okr-header [i18n]="{ title: i18n.offline_page_title() }" [infoTitle]="i18n.offline_info_button()" (infoClicked)="showInfo()" />
    <ion-content>
      @if(menuRows().length > 0) {
        <ion-list lines="inset">
          <ion-list-header><ion-label>{{ i18n.offline_pages_title() }}</ion-label></ion-list-header>
          @for(row of menuRows(); track row.name) {
            <ion-item>
              <ion-label class="ion-text-wrap">
                <p><small>{{ row.name }}</small></p>
                <h2>{{ row.label }}</h2>
                @if(reading() === row.name) {
                  <p>{{ i18n.offline_pages_reading() }}</p>
                } @else if(row.saved) {
                  <p>{{ countLabel(row) }} · {{ row.size }}</p>
                  @if(row.stored < row.images) {
                    <p>{{ partialLabel(row) }}@if(waitingForWifi()) { · {{ i18n.offline_waitingWifi() }} }</p>
                  } @else {
                    <p>{{ storedLabel(row) }}</p>
                  }
                }
              </ion-label>
              @if(reading() === row.name) {
                <ion-spinner slot="end" />
              } @else if(row.saved) {
                <ion-button slot="end" fill="clear" [disabled]="busy()" [attr.title]="i18n.offline_page_refresh()" [attr.aria-label]="i18n.offline_page_refresh()" (click)="refreshPages(row.name)">
                  <ion-icon slot="icon-only" src="{{ 'reload' | svgIcon }}" />
                </ion-button>
                <ion-button slot="end" fill="clear" color="danger" [attr.title]="i18n.offline_page_remove()" [attr.aria-label]="i18n.offline_page_remove()" (click)="removePages(row.name)">
                  <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
                </ion-button>
              } @else {
                <ion-button slot="end" fill="outline" [disabled]="busy()" (click)="savePages(row)">{{ i18n.offline_pin() }}</ion-button>
              }
            </ion-item>
          }
        </ion-list>
        <ion-note class="ion-padding" style="display:block;">{{ i18n.offline_pages_hint() }}</ion-note>
      }
      <!-- the heading stays without folders: the empty text must not read as if the saved pages above were missing -->
      <ion-list lines="inset">
        <ion-list-header><ion-label>{{ i18n.offline_folders_title() }}</ion-label></ion-list-header>
        @if(rows().length === 0) {
          <okr-empty-list [message]="i18n.offline_page_empty()" />
        } @else {
          @for(row of rows(); track row.key) {
            <ion-item>
              <ion-label>
                <h2>{{ row.name }}</h2>
                <p>{{ row.files }} · {{ row.size }}</p>
                <p>{{ storedLabel(row) }}</p>
              </ion-label>
              <ion-button slot="end" fill="clear" [attr.title]="i18n.offline_page_refresh()" [attr.aria-label]="i18n.offline_page_refresh()" (click)="refresh()">
                <ion-icon slot="icon-only" src="{{ 'reload' | svgIcon }}" />
              </ion-button>
              <ion-button slot="end" fill="clear" color="danger" [attr.title]="i18n.offline_page_remove()" [attr.aria-label]="i18n.offline_page_remove()" (click)="remove(row.key)">
                <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
              </ion-button>
            </ion-item>
          }
        }
      </ion-list>
      @if(hasSaved()) {
        <ion-list lines="none">
          <ion-item>
            <!-- drawn only once its text is there: Ionic hides a label that starts empty for good -->
            @if (i18n.offline_page_mobileData(); as label) {
              <ion-toggle [checked]="allowMobileData()" (ionChange)="setMobileData($event.detail.checked)">{{ label }}</ion-toggle>
            }
          </ion-item>
          <ion-item>
            <ion-button color="danger" fill="outline" (click)="removeAll()">{{ i18n.offline_page_removeAll() }}</ion-button>
          </ion-item>
        </ion-list>
        <ion-note class="ion-padding" style="display:block;">{{ i18n.offline_page_hint() }}</ion-note>
      }
    </ion-content>
  `
})
export class OfflineFoldersPage {
  private readonly offline = inject(OfflineFolderService);
  private readonly pages = inject(OfflinePagesService);
  private readonly menuService = inject(MenuService);
  private readonly appStore = inject(AppStore);
  private readonly alertController = inject(AlertController);
  private readonly modalController = inject(ModalController);
  private readonly i18nService = inject(I18nService);
  protected readonly i18n = this.i18nService.translateAll(DOCUMENT_I18N_KEYS);

  protected readonly allowMobileData = computed(() => this.offline.index().allowMobileData);

  /** the pinned folders with their file count and stored size; empty while the gate is closed */
  protected readonly rows = computed<OfflineFolderRow[]>(() => {
    if (!this.offline.enabled()) return [];
    const index = this.offline.index();
    return Object.entries(index.folders).map(([key, folder]) => {
      const bytes = folder.documents.reduce((sum, docKey) => sum + (index.documents[docKey]?.bytes ?? 0), 0);
      return { key, name: folder.name, files: folder.documents.length, size: fileSizeUnit(bytes, 1), syncedAt: folder.syncedAt };
    });
  });

  private readonly menuItems = rxResource({
    params: () => this.pages.enabled(),
    stream: ({ params }) => params ? this.menuService.list() : of([]),
  });

  /** name -> stored label of the menus with pages this user may see, and of every saved one (also when its menu is gone) */
  private readonly labelKeys = computed<ReadonlyMap<string, string>>(() => {
    if (!this.pages.enabled()) return new Map();
    const index = this.pages.index();
    const items = this.menuItems.hasValue() ? this.menuItems.value() : [];
    const offered = offlineMenuCandidates(items, this.appStore.tenantId())
      .filter(i => !!index.menus[i.name] || hasRole(i.roleNeeded, this.appStore.currentUser()));
    const labels = new Map(offered.map(i => [i.name, i.label]));
    for (const [name, menu] of Object.entries(index.menus)) if (!labels.has(name)) labels.set(name, menu.label);
    return labels;
  });

  /** name -> translated label. Menu labels are keys of the menu's own i18n scope and may hold tokens. */
  private readonly labels = rxResource({
    params: resourceParams(() => [...this.labelKeys()]),
    stream: ({ params }) => {
      if (params.length === 0) return of(new Map<string, string>());
      const ctx = { version: '', tenantId: this.appStore.tenantId(), appDomain: this.appStore.appConfig()?.appDomain ?? '' };
      return combineLatest(params.map(([name, label]) => this.i18nService.translate(resolveMenuLabelKey(label, ctx)).pipe(
        map(text => [name, expandMenuTokens(text, ctx).trim()] as const),
      ))).pipe(map(pairs => new Map<string, string>(pairs)));
    },
  });

  protected readonly menuRows = computed<OfflineMenuRow[]>(() => {
    const index = this.pages.index();
    const labels = this.labels.hasValue() ? this.labels.value() : new Map<string, string>();
    return [...this.labelKeys()].map(([name, labelKey]) => {
      const { bytes, ...counts } = offlineMenuSize(index, name);
      const menu = index.menus[name];
      return { name, labelKey, label: labels.get(name) ?? '', saved: !!menu, ...counts, size: fileSizeUnit(bytes, 1), syncedAt: menu?.syncedAt ?? '' };
    });
  });

  /** the menu whose pages are being read from the server */
  protected readonly reading = signal<string | undefined>(undefined);
  protected readonly busy = computed(() => this.reading() !== undefined);
  protected readonly waitingForWifi = computed(() => this.pages.progress()?.waitingForWifi ?? false);
  protected readonly hasSaved = computed(() => this.rows().length > 0 || this.menuRows().some(r => r.saved));

  /** the (i) button: what stays on the device after a restart or an update */
  protected async showInfo(): Promise<void> {
    const { OfflineInfoModal } = await import('./offline-info.modal');
    const modal = await this.modalController.create({ component: OfflineInfoModal });
    await modal.present();
  }

  protected countLabel(row: OfflineMenuRow): string {
    return fill(this.i18n.offline_pages_count(), { pages: row.pages, images: row.images });
  }

  protected partialLabel(row: OfflineMenuRow): string {
    return fill(this.i18n.offline_pages_partial(), { stored: row.stored, images: row.images });
  }

  /** «Offline verfügbar machen»: read and count first, then ask, then download in the background */
  protected async savePages(row: OfflineMenuRow): Promise<void> {
    if (this.busy()) return;
    this.reading.set(row.name);
    try {
      const estimate = await this.pages.estimate(row.name);
      const size = fileSizeUnit(estimate.bytes, 1);
      if (estimate.verdict === 'refuse') {
        await notify(this.alertController, '', fill(this.i18n.offline_refuse(), { size }), this.i18n.ok());
        return;
      }
      const question = fill(this.i18n.offline_pages_confirm(), { pages: estimate.pages.length, images: estimate.images.length, size });
      if (!await confirm(this.alertController, question, this.i18n.ok(), this.i18n.cancel(), true)) return;
      this.inBackground(this.pages.pin(estimate, row.labelKey));
    } catch (err) {
      console.warn('OfflineFoldersPage: reading the pages failed', err);
      await this.notifyFailed();
    } finally {
      this.reading.set(undefined);
    }
  }

  protected async refreshPages(name: string): Promise<void> {
    if (this.busy()) return;
    this.reading.set(name);
    try {
      if (!await this.pages.refresh()) await this.notifyFailed();
    } finally {
      this.reading.set(undefined);
    }
  }

  protected async removePages(name: string): Promise<void> {
    await this.pages.unpin(name);
  }

  private async notifyFailed(): Promise<void> {
    await notify(this.alertController, '', this.i18n.offline_pages_failed(), this.i18n.ok());
  }

  /** the row shows the progress, so nothing waits for the download */
  private inBackground(work: Promise<void>): void {
    work.catch(err => console.warn('OfflineFoldersPage: saving the pages failed', err));
  }

  protected storedLabel(row: { syncedAt: string }): string {
    return fill(this.i18n.offline_stored(), { date: formatOfflineSyncedAt(row.syncedAt, this.i18nService.getActiveLang()) });
  }

  protected async refresh(): Promise<void> {
    await this.offline.syncAll();
  }

  protected async remove(key: string): Promise<void> {
    await this.offline.unpin(key);
  }

  protected async removeAll(): Promise<void> {
    if (await confirm(this.alertController, this.i18n.offline_page_removeAll(), this.i18n.ok(), this.i18n.cancel(), true)) {
      await this.offline.unpinAll();
      await this.pages.unpinAll();
    }
  }

  protected async setMobileData(allow: boolean): Promise<void> {
    if (allow === this.allowMobileData()) return;
    if (allow) {
      // setAllowMobileData waits for the folder downloads; the pages must not wait for them
      const folders = this.offline.setAllowMobileData(true);
      this.inBackground(this.pages.resume());
      await folders;
    } else {
      await this.offline.setAllowMobileData(false);
    }
  }
}
