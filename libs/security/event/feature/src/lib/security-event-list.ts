import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import {
  IonButton, IonChip, IonCol, IonIcon, IonContent, IonGrid, IonHeader, IonInput, IonLabel, IonMenuButton, IonButtons, IonNote, IonRow,
  IonSelect, IonSelectOption, IonTitle, IonToolbar,
} from '@ionic/angular';

import {
  formatStoreDateTime, inputToStoreDate, SECURITY_EVENT_TYPES, SECURITY_SEVERITIES, SECURITY_STATUSES, securityEventSubject,
  severityColor, storeDateToInput,
} from '@okr/security-event-util';
import type { SecurityEventModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';

import { SecurityEventStore } from './security-event.store';

/**
 * «Betreiber › Sicherheit» (spec 1.228 §6.2), route `/operator/security` in bka-app: the security events of every
 * tenant, newest first, filtered by severity, type, status, date range and free text. The header shows the open
 * high and medium events, and below it whether the project is locked for writing, with the switch for it. A row opens
 * the detail; so does the push deep link `/operator/security/:eventKey`.
 * Operator only (isOperator); anybody else sees a notice and no query is opened.
 */
@Component({
  selector: 'okr-security-event-list',
  standalone: true,
  imports: [
    Spinner, EmptyList, ListFilter, SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonTitle, IonMenuButton, IonContent, IonGrid, IonRow, IonCol, IonLabel,
    IonChip, IonNote, IonSelect, IonSelectOption, IonInput, IonButton, IonIcon,
  ],
  providers: [SecurityEventStore],
  styles: [`
    ion-row.data { cursor: pointer; border-bottom: 1px solid var(--ion-color-light); align-items: center; }
    ion-row.data:hover { background-color: var(--ion-color-light); }
    ion-col { word-break: break-word; }
    .severity { border-left: 4px solid var(--ion-color-medium); padding-left: 6px; }
    .severity.danger { border-left-color: var(--ion-color-danger); }
    .severity.warning { border-left-color: var(--ion-color-warning); }
    .severity.primary { border-left-color: var(--ion-color-primary); }
    .filters ion-select, .filters ion-input { min-width: 130px; }
    .filters { display: flex; flex-wrap: wrap; gap: 0 12px; padding: 0 12px; }
    .lock { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 6px 12px; background: var(--ion-background-color, #fff); }
    .lock.danger { background: var(--ion-color-danger); color: var(--ion-color-danger-contrast); }
    .lock.warning { background: var(--ion-color-warning); color: var(--ion-color-warning-contrast); }
    .lock-text { flex: 1 1 240px; word-break: break-word; }
    .lock-text span { display: block; white-space: pre-line; }
    .lock ion-button { --color: currentColor; --border-color: currentColor; }
    .counts { font-size: 0.8em; opacity: 0.9; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>
          {{ filteredCount() }}/{{ count() }} {{ i18n.title() }}
          @if (store.isOperator()) { <span class="counts"> · {{ store.openCountsText() }}</span> }
        </ion-title>
      </ion-toolbar>
      @if (store.isOperator()) {
        @let lock = store.lockBanner();
        <div class="lock" [class.danger]="lock.tone === 'danger'" [class.warning]="lock.tone === 'warning'">
          <div class="lock-text" role="status">
            @if (lock.tone === 'danger') { <strong>{{ lock.text }}</strong> } @else { {{ lock.text }} }
            @if (lock.reason) { <span>{{ lock.reason }}</span> }
          </div>
          @if (lock.canLock) {
            <ion-button size="small" fill="outline" [disabled]="store.isSettingLock()" (click)="store.setLock(true)">
              <ion-icon slot="start" src="{{ 'lock-closed' | svgIcon }}" />{{ i18n.lock_lock() }}
            </ion-button>
          }
          @if (lock.canUnlock) {
            <ion-button size="small" fill="outline" [disabled]="store.isSettingLock()" (click)="store.setLock(false)">
              <ion-icon slot="start" src="{{ 'lock-open' | svgIcon }}" />{{ i18n.lock_unlock() }}
            </ion-button>
          }
        </div>
        <okr-list-filter (searchTermChanged)="store.setSearchTerm($event)" [showIcons]="false" />
        <ion-toolbar>
          <div class="filters">
            <ion-select [label]="i18n.filter_severity()" labelPlacement="stacked" interface="popover"
              [value]="store.filter().severity" (ionChange)="store.setSeverity($event.detail.value)">
              <ion-select-option value="all">{{ i18n.filter_all() }}</ion-select-option>
              @for (s of severities; track s) { <ion-select-option [value]="s">{{ labels.severity[s]() }}</ion-select-option> }
            </ion-select>
            <ion-select [label]="i18n.filter_type()" labelPlacement="stacked" interface="popover"
              [value]="store.filter().type" (ionChange)="store.setType($event.detail.value)">
              <ion-select-option value="all">{{ i18n.filter_all() }}</ion-select-option>
              @for (t of types; track t) { <ion-select-option [value]="t">{{ labels.type[t]() }}</ion-select-option> }
            </ion-select>
            <ion-select [label]="i18n.filter_status()" labelPlacement="stacked" interface="popover"
              [value]="store.filter().status" (ionChange)="store.setStatus($event.detail.value)">
              <ion-select-option value="all">{{ i18n.filter_all() }}</ion-select-option>
              @for (s of statuses; track s) { <ion-select-option [value]="s">{{ labels.status[s]() }}</ion-select-option> }
            </ion-select>
            <ion-input type="date" [label]="i18n.filter_from()" labelPlacement="stacked"
              [value]="fromInput()" (ionChange)="store.setFrom(toStoreDate($event.detail.value))" />
            <ion-input type="date" [label]="i18n.filter_to()" labelPlacement="stacked"
              [value]="toInput()" (ionChange)="store.setTo(toStoreDate($event.detail.value))" />
          </div>
        </ion-toolbar>
        <ion-toolbar color="primary">
          <ion-grid>
            <ion-row>
              <ion-col size="4" size-md="2"><ion-label><strong>{{ i18n.col_time() }}</strong></ion-label></ion-col>
              <ion-col size-md="1" class="ion-hide-md-down"><ion-label><strong>{{ i18n.col_severity() }}</strong></ion-label></ion-col>
              <ion-col size="8" size-md="4"><ion-label><strong>{{ i18n.col_type() }}</strong></ion-label></ion-col>
              <ion-col size-md="3" class="ion-hide-md-down"><ion-label><strong>{{ i18n.col_subject() }}</strong></ion-label></ion-col>
              <ion-col size-md="1" class="ion-hide-md-down"><ion-label><strong>{{ i18n.col_country() }}</strong></ion-label></ion-col>
              <ion-col size-md="1" class="ion-hide-md-down"><ion-label><strong>{{ i18n.col_count() }}</strong></ion-label></ion-col>
            </ion-row>
          </ion-grid>
        </ion-toolbar>
      }
    </ion-header>

    <ion-content>
      @if (!store.isOperator()) {
        <p class="ion-padding"><ion-note>{{ i18n.not_operator() }}</ion-note></p>
      } @else if (store.isLoading()) {
        <okr-spinner />
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="i18n.empty()" />
      } @else {
        <ion-grid>
          @for (row of rows(); track row.key) {
            <ion-row class="data" (click)="store.openDetail(row.key)">
              <ion-col size="4" size-md="2">
                <ion-label class="severity" [class]="row.color">{{ row.time }}</ion-label>
              </ion-col>
              <ion-col size-md="1" class="ion-hide-md-down">
                <ion-chip [color]="row.color">{{ row.severity }}</ion-chip>
              </ion-col>
              <ion-col size="8" size-md="4">
                <ion-label>
                  {{ row.type }}
                  <p class="ion-hide-md-up">{{ row.subject }} {{ row.country }}</p>
                  @if (row.status !== 'open') { <p><ion-note>{{ row.statusLabel }}</ion-note></p> }
                </ion-label>
              </ion-col>
              <ion-col size-md="3" class="ion-hide-md-down"><ion-label>{{ row.subject }}</ion-label></ion-col>
              <ion-col size-md="1" class="ion-hide-md-down"><ion-label>{{ row.country }}</ion-label></ion-col>
              <ion-col size-md="1" class="ion-hide-md-down"><ion-label>{{ row.count }}</ion-label></ion-col>
            </ion-row>
          }
        </ion-grid>
      }
    </ion-content>
  `,
})
export class SecurityEventList {
  protected readonly store = inject(SecurityEventStore);
  protected readonly i18n = this.store.i18n;
  protected readonly labels = this.store.labels;

  /** from the push deep link `/operator/security/:eventKey`; opens that event's detail */
  public readonly eventKey = input<string | undefined>();

  protected readonly severities = SECURITY_SEVERITIES;
  protected readonly types = SECURITY_EVENT_TYPES;
  protected readonly statuses = SECURITY_STATUSES;
  protected readonly toStoreDate = inputToStoreDate;

  protected readonly count = computed(() => this.store.events().length);
  protected readonly filteredCount = computed(() => this.store.filteredEvents().length);
  protected readonly fromInput = computed(() => storeDateToInput(this.store.filter().from));
  protected readonly toInput = computed(() => storeDateToInput(this.store.filter().to));

  protected readonly rows = computed(() => this.store.filteredEvents().map((e: SecurityEventModel) => ({
    key: e.okey,
    time: formatStoreDateTime(e.createdAt),
    color: severityColor(e.severity),
    severity: this.label(this.labels.severity, e.severity),
    type: this.label(this.labels.type, e.type),
    status: e.status,
    statusLabel: this.label(this.labels.status, e.status),
    subject: securityEventSubject(e),
    country: e.country,
    count: e.count,
  })));

  constructor() {
    // the deep link opens its event once the operator is known; a later route change opens the new one
    effect(() => {
      const key = this.eventKey();
      if (!key || !this.store.isOperator()) return;
      untracked(() => void this.store.openDetail(key));
    });
  }

  /** A data-driven label; an unknown value (a newer server) shows as itself. */
  private label<T extends string>(labels: Record<T, () => string>, value: T): string {
    return labels[value]?.() ?? value;
  }
}
