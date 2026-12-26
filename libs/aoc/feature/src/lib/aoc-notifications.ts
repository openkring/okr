import { Component, computed, inject } from '@angular/core';
import { IonButtons, IonContent, IonHeader, IonItem, IonLabel, IonList, IonMenuButton, IonTitle, IonToggle, IonToolbar } from '@ionic/angular';

import { notificationDeviationsText, NotificationRow } from '@okr/aoc-util';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';

import { AocNotificationsStore } from './aoc-notifications.store';

/**
 * AOC «Benachrichtigungen» (spec 1.241 §10): how each user of the tenant is notified, where it differs from the
 * tenant default. Shows the name and the settings only, no address and no other personal data.
 */
@Component({
  selector: 'okr-aoc-notifications',
  standalone: true,
  imports: [
    Spinner, EmptyList, ListFilter,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonList, IonItem, IonLabel, IonToggle,
  ],
  providers: [AocNotificationsStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ rows().length }}/{{ store.rows().length }} {{ store.i18n.title() }}</ion-title>
      </ion-toolbar>
      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        [strings]="sourceOptions()"
        [stringLabels]="sourceLabels()"
        stringsName="notificationSource"
        [stringsLabel]="store.i18n.source_label()"
        [selectedString]="store.source()"
        (stringsChanged)="store.setSource($event)"
      />
      <ion-toolbar>
        <ion-item lines="none">
          <!-- ion-toggle hides its label for good when the text is still empty at its first render -->
          @if (store.i18n.only_deviating(); as label) {
            <ion-toggle [checked]="store.onlyDeviating()" (ionChange)="store.setOnlyDeviating($event.detail.checked)"
              labelPlacement="end" justify="start">{{ label }}</ion-toggle>
          }
        </ion-item>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if (store.isLoading()) {
        <okr-spinner />
      } @else if (store.rows().length === 0) {
        <!-- a failed read arrives as an empty list; a loaded one holds at least the admin who is looking -->
        <okr-empty-list [message]="store.i18n.load_failed()" />
      } @else if (rows().length === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-list lines="inset">
          @for (row of rows(); track row.user.okey) {
            <ion-item button [detail]="false" (click)="store.edit(row)">
              <ion-label class="ion-text-wrap">
                <h2>{{ row.name || store.i18n.no_name() }}</h2>
                <p>{{ deviationsText(row) }}</p>
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class AocNotifications {
  protected readonly store = inject(AocNotificationsStore);

  protected readonly rows = computed(() => this.store.filteredRows());
  protected readonly sourceOptions = computed<string[]>(() => ['all', ...this.store.sources()]);
  /** parallel to sourceOptions */
  protected readonly sourceLabels = computed(() =>
    [this.store.i18n.source_all(), ...this.store.sources().map((source) => this.store.texts().source[source])]);

  protected deviationsText(row: NotificationRow): string {
    return notificationDeviationsText(row, this.store.texts());
  }
}
