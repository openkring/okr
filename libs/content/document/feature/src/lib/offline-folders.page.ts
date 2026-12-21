import { Component, computed, inject } from '@angular/core';
import { AlertController, IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonNote, IonToggle } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Header } from '@okr/shared-ui';
import { I18nService } from '@okr/shared-i18n';
import { confirm } from '@okr/shared-util-angular';
import { fileSizeUnit, fill } from '@okr/shared-util-core';
import { OfflineFolderService } from '@okr/content-document-data-access';
import { DOCUMENT_I18N_KEYS } from '@okr/content-document-util';

/** One row of the «Offline gespeichert» page. */
interface OfflineFolderRow {
  key: string;
  name: string;
  files: number;
  size: string;
  syncedAt: string;
}

/**
 * «Offline gespeichert» (spec 1.237 §3): the folders this user keeps on this device, with the four actions
 * refresh, remove, remove all and the mobile-data switch. Read-only display, so no form and no modal.
 */
@Component({
  selector: 'okr-offline-folders-page',
  standalone: true,
  imports: [SvgIconPipe, EmptyList, Header, IonContent, IonList, IonItem, IonLabel, IonNote, IonButton, IonIcon, IonToggle],
  template: `
    <okr-header [i18n]="{ title: i18n.offline_page_title() }" />
    <ion-content>
      @if(rows().length === 0) {
        <okr-empty-list [message]="i18n.offline_page_empty()" />
      } @else {
        <ion-list lines="inset">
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
        </ion-list>
        <ion-list lines="none">
          <ion-item>
            <ion-toggle [checked]="allowMobileData()" (ionChange)="setMobileData($event.detail.checked)">{{ i18n.offline_page_mobileData() }}</ion-toggle>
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
  private readonly alertController = inject(AlertController);
  protected readonly i18n = inject(I18nService).translateAll(DOCUMENT_I18N_KEYS);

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

  protected storedLabel(row: OfflineFolderRow): string {
    const date = new Date(row.syncedAt);
    const text = Number.isNaN(date.getTime()) ? row.syncedAt : date.toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' });
    return fill(this.i18n.offline_stored(), { date: text });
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
    }
  }

  protected async setMobileData(allow: boolean): Promise<void> {
    if (allow !== this.allowMobileData()) await this.offline.setAllowMobileData(allow);
  }
}
