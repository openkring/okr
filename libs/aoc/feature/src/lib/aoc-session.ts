// libs/aoc/feature/src/lib/aoc-session.ts
import { Component, computed, inject } from '@angular/core';
import { ActionSheetController, IonBadge, IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonChip, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar, PopoverController } from '@ionic/angular';

import { SessionModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions, dismissOverlay } from '@okr/shared-util-angular';
import { DateFormat, convertDateFormatToString, contextMenuId } from '@okr/shared-util-core';
import { SESSION_STATUS_ORDER, SessionSortField, SessionStatus, getSessionStatus, getSessionStatusColor } from '@okr/session-util';

import { AocSessionStore } from './aoc-session.store';

@Component({
  selector: 'okr-aoc-session',
  standalone: true,
  imports: [
    SvgIconPipe,
    Spinner, EmptyList, ListFilter,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonButton, IonTitle, IonIcon,
    IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonChip, IonList, IonItem, IonLabel, IonBadge, IonPopover,
  ],
  providers: [AocSessionStore],
  template: `
    <ion-header>
      <!-- title and context menu -->
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }}/{{ totalCount() }} {{ store.i18n.session_title() }}</ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="store.showStatusInfo()" [attr.aria-label]="store.i18n.session_info_title()">
            <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
          </ion-button>
          <ion-button id="{{ popupId }}">
            <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
          </ion-button>
          <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
            <ng-template>
              <ion-content>
                <ion-list>
                  <ion-item button (click)="dismissPopover('exportRaw')">
                    <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />
                    <ion-label>{{ store.i18n.session_menu_export() }}</ion-label>
                  </ion-item>
                  <ion-item button (click)="dismissPopover('showStatistics')">
                    <ion-icon slot="start" src="{{ 'chart' | svgIcon }}" />
                    <ion-label>{{ store.i18n.session_menu_statistics() }}</ion-label>
                  </ion-item>
                  <ion-item button (click)="dismissPopover('changeDuration')">
                    <ion-icon slot="start" src="{{ 'calendar' | svgIcon }}" />
                    <ion-label>{{ store.i18n.session_menu_duration() }}</ion-label>
                  </ion-item>
                </ion-list>
              </ion-content>
            </ng-template>
          </ion-popover>
        </ion-buttons>
      </ion-toolbar>

      <!-- search and status filter -->
      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        [strings]="statusOptions()"
        [stringsName]="'sessionStatus'"
        [selectedString]="selectedStatusLabel()"
        (stringsChanged)="onStatusChange($event)"
      />

      <!-- list header: click a column to sort, click again to flip the direction -->
      <ion-toolbar color="primary">
        <ion-item lines="none" color="primary">
          <div class="cols">
            @for (col of columns(); track col.field) {
              <button type="button" class="col-head c-{{ col.field }}" (click)="store.setSort(col.field)">
                <strong>{{ col.label }}</strong>
                @if (store.sortField() === col.field) {
                  <ion-icon src="{{ (store.sortAscending() ? 'arrow-up' : 'arrow-down') | svgIcon }}" />
                }
              </button>
            }
          </div>
        </ion-item>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if (store.isLoading()) {
        <okr-spinner />
      } @else {
        <ion-card>
          <ion-card-header>
            <ion-card-title>
              {{ store.uniqueUserCount() }} users &nbsp;|&nbsp;
              {{ store.anonymousCount() }} anonymous &nbsp;|&nbsp;
              {{ store.activeCount() }} active
            </ion-card-title>
          </ion-card-header>

          <!-- sessions per status: click a chip to filter the list below, click again to show all -->
          <ion-card-content>
            <ion-label color="medium">{{ store.i18n.session_col_status() }}</ion-label>
            <div class="chips">
              @for (status of statusOrder; track status) {
                <ion-chip
                  [color]="colorOf(status)"
                  [outline]="store.selectedStatus() !== status"
                  (click)="store.toggleStatusFilter(status)"
                >
                  <ion-label>{{ statusLabels()[status] }} ({{ store.statusCounts()[status] }})</ion-label>
                </ion-chip>
              }
            </div>
          </ion-card-content>

          <!-- currently logged-in users: click a chip to filter the list below -->
          @if (loggedInUsers().length > 0) {
            <ion-card-content>
              <ion-label color="medium">{{ store.i18n.session_logged_in() }} ({{ loggedInUsers().length }})</ion-label>
              <div class="chips">
                @for (user of loggedInUsers(); track user.userKey) {
                  <ion-chip
                    color="success"
                    [outline]="user.userKey !== selectedUserKey()"
                    (click)="store.toggleUserFilter(user.userKey)"
                  >
                    <ion-icon src="{{ 'person' | svgIcon }}" />
                    <ion-label>{{ user.userEmail || store.i18n.session_anonymous() }}</ion-label>
                  </ion-chip>
                }
              </div>
            </ion-card-content>
          }
        </ion-card>

        @if (sessions().length === 0) {
          <okr-empty-list [message]="store.i18n.session_empty()" />
        } @else {
          <ion-list lines="inset">
            @for (session of sessions(); track session.okey) {
              @let status = statusOf(session);
              <ion-item button (click)="showActions(session)">
                <div class="cols">
                  <div class="c-status">
                    <!-- the badge filters by its status instead of opening the actions -->
                    <ion-badge
                      class="filter-badge"
                      [color]="colorOf(status)"
                      (click)="$event.stopPropagation(); store.toggleStatusFilter(status)"
                    >{{ statusLabels()[status] }}</ion-badge>
                  </div>
                  <div class="c-platform">{{ session.os }} / {{ session.browser }}</div>
                  <div class="c-user">{{ session.userEmail || store.i18n.session_anonymous() }}</div>
                  <div class="c-started">{{ formatTime(session) }}</div>
                  <div class="c-version">{{ session.appVersion || '—' }}</div>
                </div>
              </ion-item>
            }
          </ion-list>
        }
      }
    </ion-content>
  `,
  styles: `
    .cols {
      display: grid;
      grid-template-columns: 6.5rem 9rem minmax(0, 1fr) 12rem 5rem;
      gap: 8px;
      align-items: center;
      width: 100%;
      padding: 6px 0;
    }
    .cols > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .col-head {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0;
      background: none;
      border: none;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .filter-badge { cursor: pointer; }
    @media (max-width: 767px) {
      .cols { grid-template-columns: 5.5rem minmax(0, 1fr) 9rem; }
      .c-platform, .c-version { display: none !important; }
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 6px;
    }
  `,
})
export class AocSession {
  protected readonly store = inject(AocSessionStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly popoverController = inject(PopoverController);

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected readonly sessions = computed(() => this.store.filteredSessions());
  protected readonly filteredCount = computed(() => this.store.filteredSessions().length);
  protected readonly totalCount = computed(() => this.store.allSessions().length);
  protected readonly popupId = contextMenuId('c_sessions');
  protected readonly loggedInUsers = computed(() => this.store.loggedInUsers());
  protected readonly selectedUserKey = computed(() => this.store.selectedUserKey());

  private readonly statusValues: ReadonlyArray<'all' | 'active' | 'stale' | 'orphaned' | 'ended'> = ['all', 'active', 'stale', 'orphaned', 'ended'];
  protected readonly statusLabels = computed<Record<string, string>>(() => ({
    all: this.store.i18n.session_status_all(),
    active: this.store.i18n.session_status_active(),
    stale: this.store.i18n.session_status_stale(),
    orphaned: this.store.i18n.session_status_orphaned(),
    ended: this.store.i18n.session_status_ended(),
  }));
  protected readonly statusOrder = SESSION_STATUS_ORDER;
  protected readonly columns = computed<{ field: SessionSortField; label: string }[]>(() => [
    { field: 'status', label: this.store.i18n.session_col_status() },
    { field: 'platform', label: this.store.i18n.session_col_platform() },
    { field: 'user', label: this.store.i18n.session_col_user() },
    { field: 'started', label: this.store.i18n.session_col_time() },
    { field: 'version', label: this.store.i18n.session_col_version() },
  ]);
  protected readonly statusOptions = computed(() => this.statusValues.map(v => this.statusLabels()[v]));
  protected readonly selectedStatusLabel = computed(() => this.statusLabels()[this.store.selectedStatus()]);
  protected onStatusChange(label: string): void {
    const match = this.statusValues.find(v => this.statusLabels()[v] === label);
    this.store.setStatus(match ?? 'all');
  }

  /* ---------------- context menu ---------------- */
  protected async dismissPopover(action: string): Promise<void> {
    // same race as MenuStore.selectMenuItem: dismissOnSelect may have closed it already (SCS-5G)
    await dismissOverlay(this.popoverController, action);
  }

  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const method = $event.detail.data;
    if (!method) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (method) {
      case 'exportRaw': await this.store.export('raw'); break;
      case 'showStatistics': await this.store.showStatistics(); break;
      case 'changeDuration': await this.store.changeDuration(); break;
    }
  }

  /* ---------------- ActionSheet ---------------- */
  protected async showActions(session: SessionModel): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.session_as_title());
    options.buttons.push(createActionSheetButton('session.view', this.store.i18n.session_view(), this.imgixBaseUrl, 'eye-on'));
    if (session.userKey) {
      options.buttons.push(createActionSheetButton('session.editUser', this.store.i18n.session_edit_user(), this.imgixBaseUrl, 'edit'));
      options.buttons.push(createActionSheetButton('session.editPerson', this.store.i18n.session_edit_person(), this.imgixBaseUrl, 'person'));
      options.buttons.push(createActionSheetButton('session.hideUser', this.store.i18n.session_hide_user(), this.imgixBaseUrl, 'eye-off'));
    } else {
      options.buttons.push(createActionSheetButton('session.hideAnonymous', this.store.i18n.session_hide_anonymous(), this.imgixBaseUrl, 'eye-off'));
    }
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'session.view': await this.store.viewSession(session); break;
      case 'session.editUser': await this.store.editUser(session); break;
      case 'session.editPerson': await this.store.editPerson(session); break;
      case 'session.hideUser': this.store.hideUser(session); break;
      case 'session.hideAnonymous': this.store.hideAnonymous(); break;
    }
  }

  /* ---------------- formatting ---------------- */
  /** Start date/time plus duration in one field; a running session has no duration yet. */
  protected formatTime(session: SessionModel): string {
    if (!session.startedAt) return '—';
    const started = convertDateFormatToString(session.startedAt, DateFormat.StoreDateTime, DateFormat.ViewDateTime);
    return session.isActive ? started : `${started} · ${this.formatDuration(session.durationSeconds)}`;
  }

  private formatDuration(s: number): string {
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  }

  protected statusOf(session: SessionModel): SessionStatus {
    return getSessionStatus(session, Date.now());
  }

  protected colorOf(status: SessionStatus): string {
    return getSessionStatusColor(status);
  }
}
