import { Component, computed, inject } from '@angular/core';
import { IonContent } from '@ionic/angular';

import { DOCUMENT_I18N_KEYS, DocumentI18n } from '@okr/content-document-util';
import { I18nService } from '@okr/shared-i18n';
import { Header } from '@okr/shared-ui';

/** The kinds of data on the device, in the order of the table. */
const ROWS = ['maps', 'folders', 'pages', 'journal', 'tracker', 'other', 'login'] as const;

/**
 * The (i) help of «Offline gespeichert» (spec 1.247 §8): which data stays on the device after a restart or an update
 * of the app, and what removes it. Read-only, so no form and no change-confirmation.
 */
@Component({
  selector: 'okr-offline-info-modal',
  standalone: true,
  imports: [Header, IonContent],
  styles: [`
    p, li { font-size: 15px; line-height: 1.5; }
    ul { padding-left: 20px; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; line-height: 1.45; }
    th, td { padding: 8px; text-align: left; vertical-align: top; }
    tr { border-bottom: 1px solid var(--ion-color-light-shade); }
    /* on a phone every row is a block: name, then the two answers with their column title */
    @media (width <= 600px) {
      thead { display: none; }
      tr, th, td { display: block; }
      tr { padding: 8px 0; }
      th, td { padding: 2px 0; }
      td::before { content: attr(data-label) ': '; color: var(--ion-color-medium); }
    }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.offline_info_title() }" [isModal]="true" />
    <ion-content class="ion-padding">
      <p>{{ i18n.offline_info_intro() }}</p>
      <table>
        <thead>
          <tr>
            <th scope="col">{{ i18n.offline_info_col_data() }}</th>
            <th scope="col">{{ i18n.offline_info_col_kept() }}</th>
            <th scope="col">{{ i18n.offline_info_col_removed() }}</th>
          </tr>
        </thead>
        <tbody>
          @for (row of rows(); track row.key) {
            <tr>
              <th scope="row">{{ row.data }}</th>
              <td [attr.data-label]="i18n.offline_info_col_kept()">{{ row.kept }}</td>
              <td [attr.data-label]="i18n.offline_info_col_removed()">{{ row.removed }}</td>
            </tr>
          }
        </tbody>
      </table>
      <ul>
        <li>{{ i18n.offline_info_note_delete() }}</li>
        <li>{{ i18n.offline_info_note_logout() }}</li>
        <li>{{ i18n.offline_info_note_thumbnails() }}</li>
      </ul>
    </ion-content>
  `,
})
export class OfflineInfoModal {
  protected readonly i18n = inject(I18nService).translateAll(DOCUMENT_I18N_KEYS) as DocumentI18n;

  protected readonly rows = computed(() => ROWS.map(key => ({
    key,
    data: this.i18n[`offline_info_${key}_data`](),
    kept: this.i18n[`offline_info_${key}_kept`](),
    removed: this.i18n[`offline_info_${key}_removed`](),
  })));
}
