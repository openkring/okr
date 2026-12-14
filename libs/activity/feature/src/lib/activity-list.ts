import { Component, computed, inject } from '@angular/core';
import { IonButton, IonContent, IonHeader, IonToolbar, IonButtons, IonTitle, IonMenuButton, IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { ActivityModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';

import { ActivityStatsChart } from './activity-stats-chart';
import { ActivityStore } from './activity.store';

@Component({
  selector: 'okr-activity-list',
  standalone: true,
  imports: [
    SvgIconPipe,
    EmptyList, ListFilter, Spinner, ActivityStatsChart,
    IonHeader, IonToolbar, IonButtons, IonTitle, IonMenuButton, IonIcon,
    IonContent, IonItem, IonLabel, IonList, IonButton,
  ],
  providers: [ActivityStore],
  styles: [`
    ion-label.scope  { font-size: 0.75rem; color: var(--ion-color-medium); min-width: 80px; }
    ion-label.action { font-size: 0.75rem; color: var(--ion-color-medium); min-width: 80px; }
    ion-label.author { font-size: 0.85rem; }
    ion-label.ts     { font-size: 0.75rem; color: var(--ion-color-medium); text-align: right; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="primary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.i18n.title() }}</ion-title>
      </ion-toolbar>
      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
      />
    </ion-header>

    <ion-content>
      @if(!store.isLoading()) {
        <okr-activity-stats-chart [stats]="store.dailyStats()" [labels]="statsLabels()" />
      }
      @if(store.isLoading()) {
        <okr-spinner />
      } @else if(store.activities().length === 0) {
        <okr-empty-list message="{{ store.i18n.empty() }}" />
      } @else {
        <ion-list lines="inset">
          @for(activity of store.activities(); track activity.okey) {
            <ion-item (click)="showActions(activity)">
              <ion-icon slot="start" src="{{ getScopeIcon(activity) | svgIcon }}" />
              <ion-label class="scope">{{ activity.scope }}</ion-label>
              <ion-label class="action">{{ activity.action }}</ion-label>
              @if(activity.scope === 'auth') {
                <ion-label class="author">{{ activity.payload }}</ion-label>
              } @else if(activity.scope === 'game') {
                <ion-label class="author">{{ activity.payload }} · {{ activity.author?.name1 }} {{ activity.author?.name2 }}</ion-label>
              } @else {
                <ion-label class="author">{{ activity.author?.name1 }} {{ activity.author?.name2 }}</ion-label>
              }
              <ion-label class="ts" slot="end">{{ formatTimestamp(activity.timestamp) }}</ion-label>
            </ion-item>
          }
        </ion-list>
      }
      @if(!store.isLoading()) {
        <!-- the list holds the last windowDays days only; this extends it -->
        <ion-button expand="block" fill="clear" (click)="store.loadOlder()">{{ loadOlderLabel() }}</ion-button>
      }
    </ion-content>
  `
})
export class ActivityList {
  protected readonly store = inject(ActivityStore);

  // inputs
  // no contextmenu nor listId needed

  protected readonly loadOlderLabel = computed(() => fill(this.store.i18n.load_older(), { days: this.store.windowDays() }));
  protected readonly statsLabels = computed(() => ({
    title:  this.store.i18n.stats_title(),
    users:  this.store.i18n.stats_users(),
    logins: this.store.i18n.stats_logins(),
    errors: this.store.i18n.stats_errors(),
    usage:  this.store.i18n.stats_usage(),
  }));

  // methods
  protected formatTimestamp(ts: string): string {
    if (!ts || ts.length !== 14) return ts;
    return convertDateFormatToString(ts, DateFormat.StoreDateTime, DateFormat.ViewDateTime, false);
  }

  protected getScopeIcon(activity: ActivityModel): string {
    if (activity.scope === 'game') return 'game-' + activity.payload;
    const map: Record<string, string> = {
      auth: 'lock-closed', person: 'person', org: 'org', group: 'group',
      membership: 'membership', calevent: 'calendar-number', task: 'checkbox-circle',
      resource: 'resource', chat: 'chatbubble', rag: 'chatbox', address: 'address',
      folder: 'folder', calendar: 'calendar', user: 'admin',
    };
    return map[activity.scope] ?? 'other';
  }

  protected async showActions(activity: ActivityModel): Promise<void> {
    await this.store.view(activity);
  }
}
