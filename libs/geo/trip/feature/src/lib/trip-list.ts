import { Component, computed, DestroyRef, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { switchMap } from 'rxjs/operators';
import { ActionSheetController, IonButton, IonButtons, IonContent, IonFab, IonFabButton, IonHeader, IonIcon, IonInfiniteScroll, IonInfiniteScrollContent, IonItem, IonItemDivider, IonLabel, IonList, IonMenuButton, IonPopover, IonProgressBar, IonRefresher, IonRefresherContent, IonTitle, IonToolbar } from '@ionic/angular';

import { ConnectionStatusButton, EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetDivider, createActionSheetOptions, keepDefaultTrue } from '@okr/shared-util-angular';
import { RoleName, TripModel } from '@okr/shared-models';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { MenuService } from '@okr/cms-menu-data-access';

import { canExportTrips, formatTripTime, isTripEditable, tripListTitleKey } from '@okr/trip-util';
import { TripStore } from './trip.store';
import { getCategoryIcon, getCurrentTime, getWeekdayI18nKey, getYear, getYearList, hasRole, isKioskOnly, contextMenuId } from '@okr/shared-util-core';
import { TranslatePipe } from '@okr/shared-i18n';
import { AsyncPipe } from '@angular/common';
import { AvatarDisplay } from '@okr/avatar-ui';

/** The list reconnects on wake only after the page was hidden for at least this long. */
const WAKE_REFRESH_MS = 5 * 60_000;

@Component({
  selector: 'okr-trip-list',
  standalone: true,
  imports: [
    SvgIconPipe, PrettyDatePipe, TranslatePipe, AsyncPipe, RouterLink,
    Spinner, EmptyList, ListFilter, AvatarDisplay, Menu, ConnectionStatusButton,
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonMenuButton,
    IonIcon, IonContent, IonList, IonItem, IonLabel, IonItemDivider, IonPopover,
    IonFab, IonFabButton, IonRefresher, IonRefresherContent, IonInfiniteScroll, IonInfiniteScrollContent, IonProgressBar
  ],
  providers: [TripStore],
  template: `
    <ion-header>
      @if(contextMenuName() !== 'disable') {
        <ion-toolbar color="secondary" [class.kiosk-toolbar]="isKiosk()">
          @if(isKiosk()) {
            <!-- the kiosk has no menu, so the connection dot takes the hamburger's place —
                 it is the one thing someone standing at the boathouse iPad needs to see -->
            <ion-buttons slot="start">
              <okr-connection-status-button />
              <!-- the boathouse iPad has no status bar: the clock tells whoever logs a trip what time it is -->
              <ion-label class="clock">{{ currentTime() }}</ion-label>
            </ion-buttons>
          } @else if(showMenuButton() === true) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ title() }}</ion-title>
          <ion-buttons slot="end">
            @if(isKiosk() || isAdmin()) {
              <!-- «when does the next bus go?» — the departure board of the club's own place (spec 1.130);
                   admins see it too, so the kiosk board can be checked away from the boathouse -->
              <ion-button routerLink="/trips/departures">
                <ion-icon slot="icon-only" src="{{'bus' | svgIcon}}" />
              </ion-button>
            }
            <ion-button (click)="store.showInfo()">
              <ion-icon slot="icon-only" src="{{'info-circle' | svgIcon}}" />
            </ion-button>
          </ion-buttons>
          @if (canOpenContextMenu()) {
            <ion-buttons slot="end">
              @if (menuItemsStore.canOpen(contextMenuName())) {
                <ion-button id="{{ popupId }}">
                  <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon}}" />
                </ion-button>
                <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"
                  (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                  <ng-template>
                    <ion-content>
                      <okr-menu [menuName]="contextMenuName()" [excludeNames]="excludedMenuNames()" />
                    </ion-content>
                  </ng-template>
                </ion-popover>
              }
            </ion-buttons>
          }
        </ion-toolbar>
      }

      <ion-toolbar>
        <!-- state filter only for privileged users/admins: it exists to find revised/cancelled
             trips, not something the kiosk crew needs while logging a trip -->
        <okr-list-filter
          (searchTermChanged)="store.setSearchTerm($event)"
          (yearChanged)="store.setSelectedYear($event)" [years]="years()"
          [states]="isPrivileged() ? states() : undefined" [selectedState]="selectedState()"
          (stateChanged)="store.setSelectedState($event)"
        />
        @if (store.isLoading() && store.filteredTrips().length > 0) {
          <ion-progress-bar type="indeterminate" />
        }
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <!-- pull down to rebuild the Firestore listener: the kiosk has no browser chrome to reload with -->
      <ion-refresher slot="fixed" (ionRefresh)="reload($event)">
        <ion-refresher-content />
      </ion-refresher>
      @if (store.filteredTrips().length === 0) {
        @if (store.isLoading()) {
          <okr-spinner />
        } @else {
          <okr-empty-list [message]="store.i18n.empty()" />
        }
      } @else {
        <ion-list lines="inset">
          @for (day of store.groupedByDay(); track day.date) {
            <ion-item-divider>
              <ion-label>{{ getWeekdayI18n(day.date) | translate | async }}, {{ day.date | prettyDate}}</ion-label>
            </ion-item-divider>
            @for (trip of day.trips; track trip.okey) {
              <ion-item button (click)="showActions(trip)">
                @if(stateIcon(trip.state); as icon) {
                  <ion-icon slot="start" [color]="stateColor(trip.state)" src="{{ icon | svgIcon }}" />
                }
                <ion-label>
                  {{ formatTime(trip.startTime) }}
                  {{ trip.resource?.name2 }}
                </ion-label>
                <okr-avatar-display [avatars]="trip.participants" [showName]="false" />
                @if(trip.cox; as cox) {
                  <!-- the cox of an 8x, shown after the rowers -->
                  <okr-avatar-display [avatars]="[cox]" [showName]="false" />
                }
                <ion-label slot="end">
                  {{ trip.distance }} km
                </ion-label>
              </ion-item>
            }
          }
        </ion-list>
      }
      @if (store.canLoadEarlier()) {
        <!-- the infinite scroll never fires on a list shorter than the screen, hence the row as well -->
        <ion-item button lines="none" [detail]="false" [disabled]="store.isLoading()" (click)="store.loadEarlier()">
          <ion-label color="primary" class="ion-text-center">{{ store.i18n.load_earlier() }}</ion-label>
        </ion-item>
        <ion-infinite-scroll (ionInfinite)="onInfinite($event)">
          <ion-infinite-scroll-content />
        </ion-infinite-scroll>
      }
      @if (store.locked()) {
        <!-- Remotely locked by an admin: the list stays readable, nothing can be written. The
             banner is pointer-events:none so it does not swallow scrolling or taps underneath. -->
        <div class="locked-banner" aria-hidden="true">
          <span>{{ store.i18n.lock_banner() }}</span>
        </div>
        <ion-item color="warning" lines="none">
          <ion-icon slot="start" src="{{ 'lock-closed' | svgIcon }}" />
          <ion-label class="ion-text-wrap">{{ store.i18n.locked() }}</ion-label>
        </ion-item>
      }
      @if (isKiosk() && store.canWrite()) {
        <ion-fab slot="fixed" vertical="bottom" horizontal="end" style="margin-bottom: 50px; margin-right: 50px;">
          <ion-fab-button class="kiosk-fab" (click)="store.createTrip()">
            <ion-icon src="{{ 'add' | svgIcon }}" />
          </ion-fab-button>
        </ion-fab>
      }
    </ion-content>
  `,
  styles: [`
    /* kiosk (tablet, large font): grow the toolbar by 50% and park the end buttons
       at its bottom, away from the right border, so they stay in thumb reach */
    .kiosk-toolbar {
      --min-height: 84px; /* 56px default toolbar + 50% */
    }
    .kiosk-toolbar ion-buttons[slot="end"] {
      align-self: flex-end;
      margin-bottom: 8px;
      margin-inline-end: 24px;
    }
    .clock {
      font-variant-numeric: tabular-nums;
      margin-inline-start: 8px;
    }
    .kiosk-fab {
      --border-radius: 50%;
      width: 96px;
      height: 96px;
    }
    .kiosk-fab ion-icon {
      font-size: 48px;
    }
    /* remote read-only mode, visible from across the boathouse. Fixed (not absolute) so it does
       not scroll away, pointer-events:none so the list underneath stays scrollable and tappable,
       and low-opacity so the trips remain readable through it. */
    .locked-banner {
      position: fixed;
      inset: 0;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      pointer-events: none;
    }
    .locked-banner span {
      transform: rotate(-35deg);
      font-size: 20vw;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      white-space: nowrap;
      color: var(--ion-color-danger, #eb445a);
      opacity: 0.18;
    }
  `],
})
export class TripList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(TripStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly menuService = inject(MenuService);

  // inputs
  public listId = input('all');
  public contextMenuName = input.required<string>();
  public color = input('secondary');
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone
  public showMenuButton = input(true, { transform: keepDefaultTrue });

  // derived
  protected readonly popupId = contextMenuId('c_trips');
  // the header follows the trip type: «Reisen» on /trips/travel/…, «Logbuch» on /trips/logbuch/…
  protected readonly title = computed(() => this.store.i18n[tripListTitleKey(this.store.type())]());

  // the context menu doc carries its own roleNeeded; honour it instead of hard-coding kiosk/admin
  private readonly contextMenu = toSignal(toObservable(this.contextMenuName).pipe(
    switchMap(name => this.menuService.read(name))
  ));
  protected readonly canOpenContextMenu = computed(() =>
    !this.store.locked() && hasRole(this.contextMenu()?.roleNeeded, this.currentUser()));

  // filters
  protected selectedState = linkedSignal(() => this.store.selectedState());
  protected selectedYear = linkedSignal(() => this.store.selectedYear());

  // derived
  protected currentUser = computed(() => this.store.currentUser());
  // kiosk-ONLY, not hasRole('kiosk'): that also matches admin and leaked the kiosk toolbar
  // (connection dot instead of hamburger, giant FAB) into the normal app list.
  protected readonly isKiosk = computed(() => isKioskOnly(this.currentUser()));
  protected readonly isPrivileged = computed(() => hasRole('privileged', this.currentUser()));
  protected readonly isAdmin = computed(() => hasRole('admin', this.currentUser()));
  // a menu row holds a single role, the export is for two (privileged, resourceAdmin)
  protected readonly excludedMenuNames = computed(() => canExportTrips(this.currentUser()) ? [] : ['trip-exportraw']);
  protected states = computed(() => this.store.appStore.tryGetCategory('trip_state'));
  // up to next year: a kiosk left open over New Year must still reach the new trips
  protected readonly years = computed(() => getYearList(getYear() + 1, 6));

  // constants
  protected readonly formatTime = formatTripTime;

  // wall clock shown next to the connection dot, ticked every 10s (hh:mm needs no finer resolution)
  protected readonly currentTime = signal(getCurrentTime());

  /** The infinite scroll waiting for the month it asked for. */
  private pendingInfinite: HTMLIonInfiniteScrollElement | undefined;

  constructor() {
    // read earlierMonths too: a cached month arrives without isLoading ever changing
    effect(() => {
      this.store.earlierMonths();
      if (this.store.isLoading() || !this.pendingInfinite) return;
      void this.pendingInfinite.complete();
      this.pendingInfinite = undefined;
    });

    const clockId = setInterval(() => this.currentTime.set(getCurrentTime()), 10_000);
    inject(DestroyRef).onDestroy(() => clearInterval(clockId));

    // the listId (a `trip_type` category value, e.g. 'logbuch') partitions the list by trip type
    effect(() => this.store.setType(this.listId()));

    // A kiosk iPad sleeps for hours; iOS suspends the page and the Firestore listen stream can
    // come back dead (or has errored into the empty-list fallback), leaving the list frozen.
    // Rebuild it when the device wakes up after a real pause: it reads the shown trips again, so a
    // short tab switch must not trigger it.
    document.addEventListener('visibilitychange', this.reloadOnWake);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', this.reloadOnWake));
  }

  /** When the page was last hidden; 0 = unknown, which counts as a long pause. */
  private hiddenSince = 0;

  private readonly reloadOnWake = (): void => {
    if (document.hidden) {
      this.hiddenSince = Date.now();
      return;
    }
    if (Date.now() - this.hiddenSince >= WAKE_REFRESH_MS) void this.store.refresh();
  };

  protected onInfinite(event: Event): void {
    this.pendingInfinite = event.target as HTMLIonInfiniteScrollElement;
    this.store.loadEarlier();
  }

  /** Manual refresh (pull-to-refresh). Bounded: without a connection it gives up after a few seconds. */
  protected async reload(event: CustomEvent): Promise<void> {
    const refresher = event.target as HTMLIonRefresherElement;
    try {
      await this.store.refresh();
    } finally {
      void refresher.complete();
    }
  }

  /******************************* context menu *************************************** */
  protected getWeekdayI18n(date: string): string {
    return getWeekdayI18nKey(date, false);
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      case 'add': await this.store.createTrip(); break;
      case 'reportDamage': await this.store.reportDamage(this.currentUser()); break;
      case 'callSupport': await this.store.callSupport(); break;
      case 'showBoatStatistics': await this.store.showBoatStatistics(); break;
      case 'showPersonStatistics': await this.store.showPersonStatistics(); break;
      case 'exportRaw': await this.store.openExport(); break;
      case 'toggleLock': await this.store.toggleLogbuchLock(); break;
      // console.error, not error(): that helper stays silent unless isDebugMode is passed, which
      // turned a menu item whose url does not match any case here into a dead, unreported click.
      default: console.error(`TripList.onPopoverDismiss: no handler for menu url '${selectedMethod}'`);
    }
  }

  /******************************* actions *************************************** */

  /** Icon of the trip state, from the `trip_state` category. Compound states ('open.rev') use their base state. */
  protected stateIcon(state: string): string {
    return getCategoryIcon(this.states(), state.split('.')[0]);
  }

  protected stateColor(state: string): string {
    if (state === 'open' || state.startsWith('open')) return 'success';
    if (state === 'deleted') return 'danger';
    if (state.endsWith('.rev') || state.endsWith('.corr')) return 'warning';
    return 'medium';
  }

  /**
   * Two rules, in order (documented in full in the `trips` skill):
   *
   * Rule 0 — the pre-empt gate. The read-only view opens directly, with no ActionSheet at all,
   * when the Logbuch is locked or when the user is not a writer (kiosk, tripAdmin or admin). `canWrite`
   * already folds in the lock.
   *
   * Rule 1 — the sheet. Kiosk, tripAdmin and admin see the same buttons, in a fixed order. The
   * 15-minute edit window only hides the actions that change THIS trip (edit, end, delete); it
   * never times a tripAdmin or admin out. `copy` creates a new trip and is therefore offered on every open or
   * ended trip regardless of the window — a crew repeating yesterday's outing must not be
   * stopped by it.
   */
  protected async showActions(trip: TripModel): Promise<void> {
    const isTripAdmin = this.hasRole('tripAdmin');
    // Rule 0: writers are kiosk/tripAdmin/admin. Everyone else gets no write actions — but a registered
    // member standing at the boathouse must still be able to report a damage, so they get a
    // reduced sheet instead of the read-only modal.
    if (!this.store.canWrite()) {
      if (this.store.locked() || !this.hasRole('registered')) {
        await this.store.viewTrip(trip);
        return;
      }
      await this.showReportActions(trip);
      return;
    }

    // the edit window gates only the actions that mutate this trip; copy stays available
    const canEdit = isTripEditable(trip, isTripAdmin);
    const isOpen = trip.state === 'open' || trip.state === 'open.rev';
    // a soft-deleted trip is shown (the state filter can ask for it) but must not be edited again
    const isDeleted = trip.state === 'deleted';
    const url = this.store.imgixBaseUrl();
    const options = createActionSheetOptions(this.store.i18n.as_title());

    options.buttons.push(createActionSheetButton('view', this.store.i18n.view(), url, 'eye-on'));
    if (canEdit && !isDeleted) {
      options.buttons.push(createActionSheetButton('edit', this.store.i18n.update(), url, 'edit'));
    }
    // 'end' opens the same edit form in its closing mode — only meaningful while the boat is out
    if (canEdit && isOpen) {
      options.buttons.push(createActionSheetButton('end', this.store.i18n.end(), url, 'stop-circle'));
    }
    if (canEdit && !isDeleted) {
      options.buttons.push(createActionSheetButton('delete', this.store.i18n.delete(), url, 'trash'));
    }
    // repeats the trip in a new form (boat, crew, route prefilled) — appended after the existing
    // write actions so their trained positions stay where they are; not time-gated
    if (!isDeleted) {
      options.buttons.push(createActionSheetButton('copy', this.store.i18n.copy(), url, 'copy'));
    }
    options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('report_damage', this.store.i18n.report_damage(), url, 'warning'));
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), url, 'cancel'));

    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    if (!data) return;

    switch (data.action) {
      case 'edit':          await this.store.editTrip(trip); break;
      case 'view':          await this.store.viewTrip(trip); break;
      case 'end':           await this.store.endTrip(trip); break;
      case 'delete':        await this.store.deleteTrip(trip); break;
      case 'copy':          await this.store.copyTrip(trip); break;
      case 'report_damage': await this.store.reportDamage(this.currentUser(), trip); break;
    }
  }

  /**
   * Reduced sheet for a registered member: view the trip, or report a damage on it.
   * No write action on the trip itself — that stays with kiosk and admin (see the trips skill).
   */
  private async showReportActions(trip: TripModel): Promise<void> {
    const url = this.store.imgixBaseUrl();
    const options = createActionSheetOptions(this.store.i18n.as_title());

    options.buttons.push(createActionSheetButton('view', this.store.i18n.view(), url, 'eye-on'));
    options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('report_damage', this.store.i18n.report_damage(), url, 'warning'));
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), url, 'cancel'));

    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    if (!data) return;

    switch (data.action) {
      case 'view':          await this.store.viewTrip(trip); break;
      case 'report_damage': await this.store.reportDamage(this.currentUser(), trip); break;
    }
  }

  /******************************* helpers *************************************** */
  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

}
