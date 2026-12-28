import { Component, ComponentRef, computed, CUSTOM_ELEMENTS_SCHEMA, DestroyRef, effect, ElementRef, inject, Injector, input, linkedSignal, OnInit, PLATFORM_ID, signal, untracked, viewChild, ViewContainerRef } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, AlertController, createGesture, Gesture, IonBadge, IonButton, IonButtons, IonChip, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonDatetime, IonInfiniteScroll, IonInfiniteScrollContent, IonList, IonMenuButton, IonModal, IonPopover, IonProgressBar, IonRow, IonTextarea, IonTitle, IonToolbar, ModalController } from '@ionic/angular';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { from, of, switchMap } from 'rxjs';

import type { DateSelectArg, DatesSetArg, EventInput } from '@fullcalendar/core';
import type { CaleventFullcalendarView } from './calevent-fullcalendar-view';
import { DEFAULT_DATE } from '@okr/shared-constants';
import { AvatarInfo, CalendarSmallScreenView, CalEventModel, CourseModel, InvitationModel, PersonModel, RoleName } from '@okr/shared-models';
import { ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { DateTimeSelectModal, EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AppNavigationService, confirm, createActionSheetButton, showToast, createActionSheetDivider, createActionSheetOptions, error, isBrowser, keepDefaultTrue, lazyService, navigateByUrl, okrPrompt, QuickEntryService, resourceParams } from '@okr/shared-util-angular';
import { convertDateFormatToString, getCaleventLastDay, shiftCaleventEndDate, getTodayStr, DateFormat, addTime, debugData, getAttendanceColor, getAttendanceIcon, getAttendanceState, getAvatarInfo, getEventLocationName, getIsoDateTime, isCalendarPublic, fill, formatPattern, hasRole, locationToAvatar, parseEventString, positionToLocationAvatar, prettyFormatDate, warn, isChatBlockedError, contextMenuId, isExternalCalevent, isExternalCalendar } from '@okr/shared-util-core';

import { Menu } from '@okr/cms-menu-feature';
import { AvatarDisplay } from '@okr/avatar-ui';
import { isAdminMember } from '@okr/subject-group-util';

import { CalEventDurationPipe, canAttendCalevent, isCaleventAttendee, courseKeysOf, courseOfKey, courseSeriesPatch, isCourseOver, isCourseTrainerFor, countPollAcceptances, countPollResponses, formatDateTimeLabel, getCalEventCssClass, groupAttendeesForEmail, getOfferedOnlineMeetingWindow, isAttendanceClosed, isPastCalevent, isPersonalCalendarName, isPersonalCalevent, mayChangeCalevent, mayJoinOpenCalevent, newCalEvent, SUBSCRIBE_FOR, UNSUBSCRIBE_FOR, resetActivity, resetAttendance, resetExternalOrigin, resolveCalendars, upcomingOccurrences, type CaleventRange, extendRange, LIST_STEP_MONTHS, rangeForYearParam, legacyYearToOpen, rangeFromCalendarView, rangeStartingAt, SEARCH_STEP_MONTHS, isDateInRange, savedOutsideRangeMessage, EXTERNAL_CALENDAR_ERROR_KEYS, externalCalendarErrorCode, externalCalendarOwners, GOOGLE_SYNC_I18N_KEYS, readGoogleSyncReturn } from '@okr/calendar-calevent-util';
import { ExternalCalendarBanner, OrganiserContactModal, showCalendarSync, showExternalCalendarSubscribe, showGoogleCalendarSync } from '@okr/calendar-calevent-ui';
import { CalendarFeedService, ExternalCalendarService } from '@okr/calendar-calevent-data-access';
import type { OrganiserContactAction, OrganiserContactResult } from '@okr/calendar-calevent-ui';
import { browseUrl } from '@okr/subject-address-util';
import { CalEventStore, RecordWorkContext } from './calevent.store';

/** How long the event ActionSheet waits for «Einsatz erfassen» and the invitation lock before it opens without them. */
const RECORD_WORK_WAIT_MS = 800;


/** Swipe navigation (touch only): a gesture must travel this far before it counts as prev/next. */
const SWIPE_MIN_DISTANCE_PX = 60;
/** Dead zone at the left screen edge, reserved for Ionic's swipe-back gesture. */
const SWIPE_EDGE_GUARD_PX = 40;
/** How far the grid follows the finger, so the swipe is visibly picked up. */
const SWIPE_MAX_FOLLOW_PX = 40;

/** Press-and-hold before a touch drag starts selecting slots. Below ~400ms it fights scrolling. */
const SELECT_LONG_PRESS_MS = 500;
/** One `slotDuration`. A selection this short came from a plain click, not a deliberate drag. */
const SINGLE_SLOT_MINUTES = 30;

type AttendanceState = 'accepted' | 'declined' | 'invited';
type AttendanceFilter = AttendanceState | 'all';
/** The four sortable columns of the list view — same interaction as `RowingBoatList`. */
type CalEventSortField = 'date' | 'topic' | 'location' | 'organiser';

@Component({
    selector: 'okr-calevent-list',
    standalone: true,
    imports: [
      CalEventDurationPipe, SvgIconPipe,
      Spinner, EmptyList, AvatarDisplay, Menu, ListFilter, ExternalCalendarBanner,
      IonHeader, IonToolbar, IonButtons, IonBadge, IonChip, IonButton, IonTitle, IonMenuButton, IonIcon, IonTextarea,
      IonGrid, IonRow, IonCol, IonLabel, IonContent, IonItem, IonList, IonPopover,
      IonInfiniteScroll, IonInfiniteScrollContent, IonModal, IonDatetime, IonProgressBar
    ],
    schemas: [CUSTOM_ELEMENTS_SCHEMA],
    styles: [`
      .clickable { cursor: pointer; user-select: none; }
      .course-entry { padding: 4px 8px 0; }
      /* only visible while 'Archivierte anzeigen' is on: debris must never look like a live event */
      ion-item.archived { opacity: 0.55; font-style: italic; }
      /* 1.197: the list is a timeline — the range it shows, and rows to extend it */
      .range-line { padding-inline-start: 12px; font-size: 0.9em; color: var(--ion-color-medium); }
      ion-item.range-row { --min-height: 36px; font-size: 0.9em; }
      ion-modal.goto-modal { --width: 320px; --height: 360px; }
      ion-card-content { padding: 0px;}
      ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important;}
      ion-textarea {
        margin-top: 10px;
        min-height: 56px; /* Ionic 9 MD raised the outline field to 72px; keep the one-line height */
        --background: var(--ion-color-light-tint, #f4f5f8);
        --border-color: var(--ion-color-medium);
        --border-width: 2px;
        --border-radius: 8px;
        --padding-start: 12px;
        --padding-end: 12px;
      }
      /* empty calendar: the message floats over the (still interactive) grid */
      .calendar-host { position: relative; }
      .calendar-empty-overlay {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        z-index: 10;
        width: min(90%, 420px);
        pointer-events: none;
        opacity: 0.95;
      }

      :host ::ng-deep .fc-toolbar-title {
        font-size: 0.9rem !important;
        font-weight: 500;
      }
      :host ::ng-deep .fc-button-primary {
        background-color: var(--ion-color-primary) !important;
        border-color: var(--ion-color-primary) !important;
        color: var(--ion-color-primary-contrast) !important;
      }
      :host ::ng-deep .fc-button-primary:hover {
        background-color: var(--ion-color-primary-shade) !important;
        border-color: var(--ion-color-primary-shade) !important;
      }
      :host ::ng-deep .fc-button-primary:not(:disabled).fc-button-active {
        /* one step darker than :hover — Ionic has no var below -shade */
        background-color: color-mix(in srgb, var(--ion-color-primary-shade) 85%, black) !important;
        border-color: color-mix(in srgb, var(--ion-color-primary-shade) 85%, black) !important;
      }

      @media (max-width: 600px) {
        :host ::ng-deep .fc-toolbar-title {
          display: none !important;
        }
      }

      /* State colours. FullCalendar builds its event DOM outside Angular, so these need ::ng-deep
         and explicit colours — the --fc-* vars alone lose against FullCalendar's own rules. */
      :host ::ng-deep .fc-event.state-proposed,
      :host ::ng-deep .fc-event.state-proposed .fc-event-main {
        background-color: #5b3fa8 !important;
        border-color: #7d5fd0 !important;
        color: #e6dcff !important;
      }
      :host ::ng-deep .fc-event.state-provisional,
      :host ::ng-deep .fc-event.state-provisional .fc-event-main {
        background-color: #8a6a10 !important;
        border-color: #c89a30 !important;
        color: #fff3d6 !important;
      }
      :host ::ng-deep .fc-event.state-cancelled,
      :host ::ng-deep .fc-event.state-cancelled .fc-event-main {
        background-color: #a02020 !important;
        border-color: #d94545 !important;
        color: #ffe3e3 !important;
        text-decoration: line-through;
      }

      /* month view renders timed events as a dot + text instead of a filled block */
      :host ::ng-deep .fc-daygrid-dot-event.state-proposed { color: #7d5fd0 !important; background: none !important; }
      :host ::ng-deep .fc-daygrid-dot-event.state-provisional { color: #c89a30 !important; background: none !important; }
      :host ::ng-deep .fc-daygrid-dot-event.state-cancelled { color: #d94545 !important; background: none !important; }
      :host ::ng-deep .fc-daygrid-dot-event.state-proposed .fc-daygrid-event-dot { border-color: #7d5fd0 !important; }
      :host ::ng-deep .fc-daygrid-dot-event.state-provisional .fc-daygrid-event-dot { border-color: #c89a30 !important; }
      :host ::ng-deep .fc-daygrid-dot-event.state-cancelled .fc-daygrid-event-dot { border-color: #d94545 !important; }

      /* Badge on proposed FullCalendar events */
      :host ::ng-deep .fc-event .accept-badge {
        display: inline-block;
        background: rgba(255, 255, 255, 0.25);
        border-radius: 4px;
        padding: 0 4px;
        font-size: 0.75em;
        margin-left: 4px;
        vertical-align: middle;
      }

      /* Lock badge on a locked FullCalendar event */
      :host ::ng-deep .fc-event .lock-badge {
        display: inline-block;
        font-size: 0.85em;
        margin-right: 3px;
        vertical-align: middle;
      }
      :host ::ng-deep .fc-event.is-locked { opacity: 0.85; }

      /* List view: left border + text colour per state */
      ion-item.state-proposed { border-left: 3px solid #7d5fd0; }
      ion-item.state-provisional { border-left: 3px solid #c89a30; }
      ion-item.state-cancelled {
        border-left: 3px solid #a02020;
        --color: var(--ion-color-danger);
        text-decoration: line-through;
      }
    `,
  ],
    providers: [CalEventStore],
    template: `
    @if(showMenu()) {
      <ion-header>
        @if(contextMenuName() !== 'disable') {
          <ion-toolbar [color]="color()">
            @if(showMenuButton() === true) {
              <!-- ion-hide-lg-up: the split-pane already shows the side menu on desktop (>=lg);
                   autoHide=false so the button is not auto-removed on mobile, where users need it -->
              <ion-buttons slot="start" class="ion-hide-lg-up"><ion-menu-button [autoHide]="false" /></ion-buttons>
            }
            <!-- ion-hide-sm-down: on phones the toolbar needs the room for the buttons; the title is dropped in both views -->
            <ion-title class="ion-hide-sm-down">{{ filteredCalEventsCount()}}/{{calEventsCount()}} {{ store.i18n.calevents() }}</ion-title>
            <ion-buttons slot="end">
              <ion-button (click)="store.showInfo()" [title]="store.i18n.info_open()">
                <ion-icon slot="icon-only" src="{{'info-circle' | svgIcon }}" />
              </ion-button>
              @if(showViewToggle()) {
                <ion-button (click)="toggleView()">
                  <ion-icon slot="icon-only" src="{{ (isListView() ? 'calendar' : 'list') | svgIcon }}" />
                </ion-button>
              }
              <!-- no canChange() gate here: okr-menu already role-gates every entry (registered users
                   get 'Filter'/'Termin erfassen', privileged ones the export/schedule actions). Gating the
                   trigger as well hid the whole menu from registered users on shared calendars. -->
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"  (ionPopoverDidDismiss)="onPopoverDismiss($event)" >
                <ng-template>
                  <ion-content>
                    <okr-menu [menuName]="contextMenuName()" [forceVisible]="groupAdmin()" [forceVisibleSelf]="isPersonalCalendar()" [excludeNames]="excludedMenuNames()" [toggleStates]="{ toggleFilter: showFilter(), toggleArchived: store.showArchived() }"/>
                  </ion-content>
                </ng-template>
              </ion-popover>
            </ion-buttons>
          </ion-toolbar>
        }

        <!-- quick entry -->
        @if(canChange() && expertMode()) {
          <ion-item lines="none">
            <ion-textarea #okrQuickEntry
              (keyup.enter)="quickEntry(okrQuickEntry)"
              (ionInput)="onQuickEntryInput(okrQuickEntry)"
              [label] = "store.i18n.quick_entry_label()"
              labelPlacement = "floating"
              [placeholder] = "store.i18n.quick_entry_placeholder()"
              [counter]="true"
              fill="outline"
              [maxlength]="1000"
              [rows]="1"
              inputmode="text"
              type="text"
              [autoGrow]="true">
            </ion-textarea>
            @if(quickEntryText().length > 0) {
              <ion-icon slot="end" src="{{'cancel' | svgIcon }}" (click)="clear(okrQuickEntry)" />
            }
          </ion-item>
        }

        <!-- search and filters — hidden on small screens by default; toggled via the context-menu 'toggleFilter' action -->
        @if(showFilter()) {
          <okr-list-filter
            (searchTermChanged)="onSearchtermChange($event)"
            (tagChanged)="onTagSelected($event)" [tags]="tags()"
            (typeChanged)="onTypeSelected($event)" [types]="types()"
          />
        }

        <!-- list header -->
      @if(isListView()) {
        <!-- 1.197: the dates the list shows — visible on every screen size, not inside the collapsible filter -->
        <ion-toolbar>
          <ion-label class="range-line">{{ rangeLine() }}</ion-label>
          <ion-buttons slot="end">
            <ion-button (click)="gotoOpen.set(true)">
              <ion-icon slot="start" src="{{ 'calendar' | svgIcon }}" />
              <ion-label>{{ store.i18n.range_goto() }}</ion-label>
            </ion-button>
          </ion-buttons>
        </ion-toolbar>
        <ion-toolbar color="primary">
          <!-- attendance filter: cycles all -> accepted -> declined -> open -->
          <ion-buttons slot="start">
            <ion-button (click)="cycleAttendanceFilter()">
              @if(attendanceFilter() === 'all') {
                <ion-label>{{ store.i18n.filter_all() }}</ion-label>
              } @else {
                <ion-icon slot="icon-only" src="{{ getAttendanceIcon(attendanceFilter()) | svgIcon }}" color="{{ getAttendanceColor(attendanceFilter()) }}" />
              }
            </ion-button>
          </ion-buttons>
          <ion-grid>
            <ion-row>
              <ion-col size="6" size-md="3">
                <ion-label class="clickable" (click)="setSort('date')"><strong>{{ store.i18n.list_header_duration() }}{{ sortIcon('date') }}</strong></ion-label>
              </ion-col>
              <ion-col size="6" size-md="4">
                <ion-label class="clickable" (click)="setSort('topic')"><strong>{{ store.i18n.topic() }}{{ sortIcon('topic') }}</strong></ion-label>
              </ion-col>
              <ion-col size="3" class="ion-hide-md-down">
                <ion-label class="clickable" (click)="setSort('location')"><strong>{{ store.i18n.location() }}{{ sortIcon('location') }}</strong></ion-label>
              </ion-col>
              <ion-col size="2" class="ion-hide-md-down">
                <ion-label class="clickable" (click)="setSort('organiser')"><strong>{{ store.i18n.list_header_responsible() }}{{ sortIcon('organiser') }}</strong></ion-label>
              </ion-col>
            </ion-row>
          </ion-grid>
        </ion-toolbar>
      }

    </ion-header>
  }

  <!-- list data -->
  <ion-content #content>
    <!-- spec 1.240 §3.3: a subscribed calendar shows where its events come from; refresh / unsubscribe for its managers -->
    @if(externalCalendar(); as cal) {
      <okr-external-calendar-banner [calendar]="cal" [i18n]="store.externalI18n" [canManage]="canManageExternalCalendar()"
        [busy]="externalBusy()" (refresh)="refreshExternalCalendar(cal.okey)" (unsubscribe)="unsubscribeExternalCalendar(cal.okey)" />
    }
    <!-- «Kurse» (spec 1.132): visible to everybody who sees a group calendar whose group has courses. Lives in the
         body, not in the toolbar, because the group view suppresses the toolbar of this list. -->
    @if(courseEntryVisible()) {
      <div class="course-entry">
        <ion-chip color="primary" (click)="openCourses()">
          <ion-icon src="{{ 'school' | svgIcon }}" />
          <ion-label>{{ store.i18n.courses_entry() }} ({{ courseCount() }})</ion-label>
        </ion-chip>
      </div>
    }
    <!-- 1.197: a range loads in the background; the list and the calendar stay on screen meanwhile -->
    @if(isLoading()) {
      <ion-progress-bar type="indeterminate" />
    }
    @if(showSpinner()) {
      <okr-spinner />
    } @else {
      @if(isListView() === false) {
        <!-- calendar view: the grid stays visible even without events; the empty message
             is laid over it so the user keeps the toolbar and can still create an event. -->
        <ion-card>
          <ion-card-content>
            <div class="calendar-host" #calendarSwipe [style.display]="'block'">
              <div #calendarHost></div>
              @if(!isLoading() && filteredCalEventsCount() === 0) {
                <div class="calendar-empty-overlay">
                  <okr-empty-list [message]="store.i18n.empty()" />
                </div>
              }
            </div>
          </ion-card-content>
        </ion-card>
      } @else {
        @if(filteredCalEventsCount() === 0) {
          <ion-item class="range-row" button lines="none" (click)="loadEarlier()">
            <ion-label color="primary">{{ earlierLabel() }}</ion-label>
          </ion-item>
          @if(!isLoading()) {
            <okr-empty-list [message]="rangeEmpty()" />
          }
          <ion-item class="range-row" button lines="none" (click)="loadLater()">
            <ion-label color="primary">{{ laterLabel() }}</ion-label>
          </ion-item>
        } @else {
          <ion-item class="range-row" button lines="none" (click)="loadEarlier()">
            <ion-label color="primary">{{ earlierLabel() }}</ion-label>
          </ion-item>
          <ion-list lines="inset">
            @for(event of sortedCalEvents(); track event.okey; let i = $index) {
              <ion-item [id]="'calevent-' + i" (click)="showActions(event)" [class]="getCalEventCssClass(event.state)" [class.archived]="event.isArchived">
                <!-- always an icon in slot=start, otherwise rows without an attendance state
                     lose their leading column and the whole list misaligns. 'remove' (grey) means
                     An-/Abmeldung is not possible on this event. -->
                @if(attendanceState(event); as state) {
                  <ion-icon slot="start" src="{{ getAttendanceIcon(state) | svgIcon }}" color="{{ getAttendanceColor(state) }}" />
                } @else {
                  <ion-icon slot="start" src="{{ 'remove' | svgIcon }}" color="medium" [title]="store.i18n.attendance_not_possible()" />
                }
                <ion-label>{{ event | calEventDuration }}</ion-label>
                <ion-label>{{event.name}}</ion-label>
                <ion-label class="ion-hide-md-down">{{ locationName(event) }}</ion-label>
                @if(showMenu()) {
                <ion-label class="ion-hide-md-down"><okr-avatar-display [avatars]="event.responsiblePersons" /></ion-label>
                }
                @if(store.unseen(event); as unseen) {
                  <ion-badge slot="end" color="primary" [title]="store.i18n.activity_unseen()">{{ unseen }}</ion-badge>
                }
                @if(event.isLocked) {
                  <ion-icon slot="end" color="medium" src="{{ 'lock-closed' | svgIcon }}" [title]="store.i18n.locked_banner()" />
                }
              </ion-item>
            }
          </ion-list>
          <ion-item class="range-row" button lines="none" (click)="loadLater()">
            <ion-label color="primary">{{ laterLabel() }}</ion-label>
          </ion-item>
          <ion-infinite-scroll (ionInfinite)="onInfinite($event)">
            <ion-infinite-scroll-content />
          </ion-infinite-scroll>
        }
      }
    }
    <!-- «Gehe zu Datum»: jump the list to a month -->
    <ion-modal class="goto-modal" [isOpen]="gotoOpen()" (didDismiss)="gotoOpen.set(false)">
      <ng-template>
        <ion-datetime presentation="month-year" locale="de-ch" [value]="gotoValue()" [showDefaultButtons]="true"
          (ionChange)="onGotoMonth($any($event).detail.value)" (ionCancel)="gotoOpen.set(false)" />
      </ng-template>
    </ion-modal>
  </ion-content>
    `
})
export class CalEventList implements OnInit {
  protected readonly store = inject(CalEventStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertController = inject(AlertController);
  private readonly modalController = inject(ModalController);
  private readonly quickEntryService = inject(QuickEntryService);
  private readonly calendarFeedService = inject(CalendarFeedService);
  private readonly externalCalendarService = inject(ExternalCalendarService);
  private readonly modelSelectService = inject(ModelSelectService);
  private selectedQuickEntryPerson = signal<PersonModel | null>(null);
  private selectedQuickEntryLocation = signal<AvatarInfo | null>(null);
  protected quickEntryText = signal('');
  private isSettingQuickEntryValue = false;
  private readonly router = inject(Router);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly injector = inject(Injector);
  private readonly i18nService = inject(I18nService);
  // Lazy: a static import here would drag matrix-js-sdk before the LCP (spec 1.49, F1).
  private readonly matrixChatService = lazyService(this.injector, () =>
    import('@okr/chat-data-access').then(m => m.MatrixChatService));
  private calendarHost = viewChild('calendarHost', { read: ViewContainerRef });
  /** Wrapper around the grid — carries the swipe gesture and the follow-the-finger transform. */
  private calendarSwipeHost = viewChild('calendarSwipe', { read: ElementRef<HTMLElement> });
  protected calendarRef = signal<ComponentRef<CaleventFullcalendarView> | undefined>(undefined);
  /** Guards against a second mount while the chunk is still in flight. A signal, so that the
   *  mount effect re-runs once the flight ends — needed when the host was swapped meanwhile. */
  private readonly creatingCalendar = signal(false);

  protected readonly getCalEventCssClass = getCalEventCssClass;

  // inputs
  public listId = input.required<string>();     // calendar name or all or my
  public contextMenuName = input.required<string>(); // the name of the context menu to use or 'disable' to disable the header toolbar with the context menu
  public color = input('secondary');
  public view = input<'list' | 'grid'>('grid'); // initial view mode
  // Legacy year link (1.197): another year opens its January, anything else (current year, 98, 99,
  // missing) the default range. Route params arrive as strings or undefined, hence Number().
  public year = input(NaN, { transform: (value: unknown) => Number(value) });
  public showMenu = input<boolean>(true);   // for /public/calendar
  // withComponentInputBinding() sets unbound route inputs to undefined, overriding the input(true)
  // default — keepDefaultTrue restores the intended default while an explicit [x]="false" still wins.
  public showMenuButton = input(true, { transform: keepDefaultTrue }); // false in group view
  public showViewToggle = input(true, { transform: keepDefaultTrue }); // false when the view toggle is hoisted to a parent toolbar (group view)
  public groupAdmin = input(false);
  /**
   * Deep link from the group chat: `/calevent/<cal>/c-calevents?poll=<seriesId>` opens the poll.
   * Typed as possibly-undefined on purpose — withComponentInputBinding writes `undefined` into an
   * unbound route input and would clobber a plain `input('')` default.
   */
  public readonly poll = input<string | undefined>(undefined);
  /**
   * Deep link of a shared short link: `/calevent/my/c-calevents?event=<okey>` opens the event.
   * Same undefined-default reasoning as `poll` above.
   */
  public readonly event = input<string | undefined>(undefined);
  /**
   * Deep link of the course table's «Serie hinzufügen» (spec 1.132 §6): `/calevent/<groupKey>/c-calevents?addCourse=<courseKey>`
   * opens the edit modal for a new series of that course. The calendar page is the one place that has the group calendar
   * and its store, so the course table (a different lib, a different store) only navigates here.
   * Same undefined-default reasoning as `poll` above.
   */
  public readonly addCourse = input<string | undefined>(undefined);

  // filters
  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected selectedTag = linkedSignal(() => this.store.selectedTag());
  protected selectedType = linkedSignal(() => this.store.selectedCategory());

  // attendance filter: 'all' shows everything, the other values match the attendance state of the current user
  protected attendanceFilter = signal<AttendanceFilter>('all');

  // data
  protected calEventsCount = computed(() => this.store.calEventsCount());
  protected filteredCalEvents = computed(() => {
    const events = this.store.filteredCalEvents() ?? [];
    const filter = this.attendanceFilter();
    if (filter === 'all') return events;
    return events.filter(event => this.attendanceState(event) === filter);
  });
  protected filteredCalEventsCount = computed(() => this.filteredCalEvents().length);

  /**
   * Sort state of the list view. Local to the component (the store is shared with the calendar
   * view, which has no columns to sort by), and deliberately NOT applied inside
   * `filteredCalEvents`: FullCalendar and the year-navigation effect both rely on the store's
   * chronological order, and only the list is re-ordered here.
   */
  private readonly sortField = signal<CalEventSortField>('date');
  private readonly sortAsc = signal(true);

  /**
   * The list view's rows. `date` is the default and reproduces the store's own order, so the
   * list looks unchanged until the user clicks a header. `location` sorts by the location NAME
   * (the first part of the `name@key` tuple, i.e. what the column shows), `organiser` by the
   * last name of the first responsible person.
   */
  protected sortedCalEvents = computed(() => {
    const field = this.sortField();
    const dir = this.sortAsc() ? 1 : -1;
    return [...this.filteredCalEvents()].sort((a, b) => dir * (
      field === 'topic'    ? a.name.localeCompare(b.name) :
      field === 'location' ? this.locationName(a).localeCompare(this.locationName(b)) :
      field === 'organiser'? this.organiserName(a).localeCompare(this.organiserName(b)) :
                             (a.startDate + a.startTime).localeCompare(b.startDate + b.startTime)
    ));
  });

  /** The location name shown in the column. */
  protected locationName(event: CalEventModel): string {
    return getEventLocationName(event);
  }

  /** The last name of the first responsible person, i.e. what the organiser column leads with. */
  private organiserName(event: CalEventModel): string {
    return event.responsiblePersons?.[0]?.name2 ?? '';
  }

  /** The sort marker appended to the active column header. Same glyphs as `RowingBoatList`. */
  protected sortIcon(field: CalEventSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  /** Click a header: sort by it ascending, click the active one again to reverse. */
  protected setSort(field: CalEventSortField): void {
    this.sortAsc.set(this.sortField() === field ? !this.sortAsc() : true);
    this.sortField.set(field);
  }
  protected isLoading = computed(() => this.store.isLoading());
  protected tags = computed(() => this.store.getTags());
  protected readonly popupId = contextMenuId('c_calevent');
  protected types = computed(() => this.store.appStore.tryGetCategory('calevent_type'));
  private currentUser = computed(() => this.store.appStore.currentUser());

  /******************************** range (1.197) ******************************************* */
  /** The dates the list shows; the store loads the months of it (the calendar its visible range). */
  protected readonly listRange = linkedSignal<CaleventRange>(() => rangeForYearParam(this.year()));
  /** The dates the calendar shows, set by FullCalendar's datesSet. */
  private readonly calendarRange = signal<CaleventRange | undefined>(undefined);
  /** List view: scroll to the first event on or after this date once it is loaded (today, or a jump target). */
  private readonly scrollTarget = signal<string | undefined>(formatPattern(new Date(), 'yyyyMMdd'));
  /** An ion-infinite-scroll waiting for the range it asked for. */
  private pendingInfinite: { target: HTMLIonInfiniteScrollElement, range: CaleventRange } | undefined;
  protected readonly gotoOpen = signal(false);
  protected readonly gotoValue = computed(() => {
    const from = this.listRange().from;
    return `${from.slice(0, 4)}-${from.slice(4, 6)}`;
  });
  private readonly isSearching = computed(() => this.store.searchTerm().length > 0);
  private readonly rangeStep = computed(() => this.isSearching() ? SEARCH_STEP_MONTHS : LIST_STEP_MONTHS);
  protected readonly rangeLine = computed(() => fill(this.store.i18n.range_line(),
    { from: prettyFormatDate(this.listRange().from), to: prettyFormatDate(this.listRange().to) }));
  protected readonly rangeEmpty = computed(() => fill(this.store.i18n.range_empty(),
    { from: prettyFormatDate(this.listRange().from), to: prettyFormatDate(this.listRange().to) }));
  protected readonly earlierLabel = computed(() => this.isSearching()
    ? fill(this.store.i18n.range_search_earlier(), { from: prettyFormatDate(extendRange(this.listRange(), 'earlier', SEARCH_STEP_MONTHS).from) })
    : this.store.i18n.range_earlier());
  protected readonly laterLabel = computed(() => this.isSearching()
    ? fill(this.store.i18n.range_search_later(), { to: prettyFormatDate(extendRange(this.listRange(), 'later', SEARCH_STEP_MONTHS).to) })
    : this.store.i18n.range_later());
  /** The full spinner only on a list that has nothing to show yet; the calendar never unmounts for a load. */
  protected readonly showSpinner = computed(() => this.isListView() && this.isLoading() && this.calEventsCount() === 0);
  /** The user's small-screen preference (profile settings); legacy user docs lack the field → list.
   *  A primitive computed, so a re-streamed user doc does not reset the view the user toggled to. */
  private readonly smallScreenListView = computed(() =>
    (this.currentUser()?.smallScreenCalendarView ?? CalendarSmallScreenView.List) === CalendarSmallScreenView.List);
  // Small screens (below Ionic's sm breakpoint) start in the list unless the user chose the calendar:
  // a week grid is hard to read on a phone.
  public isListView = linkedSignal(() => this.view() === 'list' || (this.isSmallScreen && this.smallScreenListView()));
  protected expertMode = computed(() => this.hasRole('admin'));
  /** The personal calendars ('personal', 'my'): every registered user may create and manage their own events here. */
  protected isPersonalCalendar = computed(() => isPersonalCalendarName(this.store.calendarName()));

  /**
   * Die Kalender, die der Benutzer abonnieren darf: die aus seinen Mitgliedschaften plus die
   * offenen des Tenants. Spiegelt die Zugangsprüfung in `calendarFeed` — beide Seiten müssen
   * dieselbe Menge ergeben.
   */
  protected readonly subscribableCalendars = computed(() => {
    const mine = this.store.calendarsOfCurrentUser();
    return (this.store.calendarsResource.value() ?? [])
      .filter(c => mine.includes(c.okey) || isCalendarPublic(c))
      .map(c => ({ key: c.okey, title: c.title || c.name }));
  });
  /**
   * Schedule polls and the course list only exist for group calendars — hide the entries everywhere else
   * (e.g. /calevent/all).
   */
  public readonly excludedMenuNames = computed(() => {
    const names = this.store.isGroupCalendar() && !this.isSubscribedCalendar() ? [] : ['calevent-schedule', 'calevent-courses'];
    // spec 1.240: no «neuer Termin» in a subscribed calendar
    if (this.isSubscribedCalendar()) names.push('calevent-add');
    // the maintenance rows are admin-only; a group admin (forceVisible) must not see them
    return this.hasRole('admin') ? names : [...names, 'maint-divider', 'calevent-check-duplicates'];
  });
  // Courses of the group (spec 1.132): lazy, so that the course data-access lib (and the finance booking service it
  // needs) is never part of this chunk's static import graph. Only a group calendar asks; the list is the realtime
  // `courses` query of the group (index tenants, isArchived, groupKey, startDate), archived courses excluded.
  private readonly courseService = lazyService(this.injector, () =>
    import('@okr/calendar-course-data-access').then(m => m.CourseService));
  private readonly coursesResource = rxResource({
    params: resourceParams(() => this.store.groupCalendarId()),
    stream: ({ params: groupKey }) => groupKey
      ? from(this.courseService()).pipe(switchMap(service => service.list(groupKey)))
      : of([] as CourseModel[]),
  });
  protected readonly courseCount = computed(() => this.coursesResource.value()?.length ?? 0);
  /** a group calendar whose group has at least one course; everybody who sees the calendar sees the entry */
  protected readonly courseEntryVisible = computed(() => this.store.isGroupCalendar() && this.courseCount() > 0);

  private readonly scrollIndex = computed(() => {
    const target = this.scrollTarget();
    return target ? this.sortedCalEvents().findIndex(e => e.startDate >= target) : -1;
  });

  protected calendarEvents = computed<EventInput[]>(() => {
    return this.filteredCalEvents().map(event => {
      const cssClass = getCalEventCssClass(event.state);
      const isProposed = event.state === 'proposed';
      // a poll stores its answers in the event's own attendees, so both counts read from there
      const acceptanceCount = isProposed ? countPollAcceptances(event) : 0;
      const invitedCount = isProposed ? countPollResponses(event) : 0;
      const classNames = cssClass ? [cssClass] : [];
      if (event.isLocked) classNames.push('is-locked');

      const commonProps: Partial<EventInput> = {
        title: event.name,
        classNames,
        extendedProps: {
          eventKey: event.okey,
          state: event.state,
          acceptanceCount,
          invitedCount,
          isLocked: event.isLocked,
        },
      };

      const isFullDay = event.fullDay === true;
      if (isFullDay) {
        const toIsoDate = (d: string) => `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`;
        const startIso = toIsoDate(event.startDate);
        const endDate = getCaleventLastDay(event);
        // FullCalendar end is exclusive — add 1 calendar day using local-time constructor (timezone-safe)
        const ed = new Date(+endDate.slice(0,4), +endDate.slice(4,6) - 1, +endDate.slice(6,8) + 1);
        const endIso = `${ed.getFullYear()}-${String(ed.getMonth()+1).padStart(2,'0')}-${String(ed.getDate()).padStart(2,'0')}`;
        return {
          ...commonProps,
          start: startIso,
          end: endIso,
          allDay: true,
        } as EventInput;
      }
      return {
        ...commonProps,
        start: getIsoDateTime(event.startDate, event.startTime),
        end: getIsoDateTime(getCaleventLastDay(event), addTime(event.startTime, 0, event.durationMinutes)),
      } as EventInput;
    });
  });

  /** The view FullCalendar shows; kept in step by datesSet so the toggle button names it. */
  protected readonly currentView = signal('timeGridWeek');

  // computed: the i18n signals start out empty, so buttonText must re-evaluate once they resolve
  protected calendarOptions = computed(() => ({
    events: this.calendarEvents(),
    initialView: 'timeGridWeek',
    headerToolbar: {
      left: 'prev,next today',
      center: 'title',
      right: 'viewToggle'
    },
    // one button naming the current view; a click steps Tag -> Woche -> Monat -> Tag
    customButtons: {
      viewToggle: {
        text: this.viewLabel(this.currentView()),
        click: () => this.cycleView(),
      },
    },
    datesSet: (arg: DatesSetArg) => {
      this.currentView.set(arg.view.type);
      this.calendarRange.set(rangeFromCalendarView(arg.start, arg.end));
    },
    locale: 'de',
    buttonText: {
      today: this.store.i18n.cal_today(),
      month: this.store.i18n.cal_month(),
      week:  this.store.i18n.cal_week(),
      day:   this.store.i18n.cal_day(),
    },
    views: {
      timeGridWeek: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        titleFormat: (args: any) => {
          const p = (n: number) => String(n).padStart(2, '0');
          const s = args.start, e = args.end ?? args.start;
          return `${p(s.day)}.${p(s.month + 1)}–${p(e.day)}.${p(e.month + 1)}`;
        },
      },
      timeGridDay: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        titleFormat: (args: any) => {
          const p = (n: number) => String(n).padStart(2, '0');
          const s = args.start;
          return `${p(s.day)}.${p(s.month + 1)}.${s.year}`;
        },
      },
    },
    firstDay: 1,
    height: 'auto',
    slotMinTime: '05:00:00',
    slotMaxTime: '22:00:00',
    weekNumbers: true,
    editable: true,
    dateClick: (arg: any) => { this.onDateClick(arg); },
    // Long-press (touch) or click-drag (mouse) across empty slots to create an event of exactly
    // that length — the standard "block 10:00-11:30 with your finger" gesture. `select` is the
    // ONLY creation path: on a mouse a plain click fires `select` too (selectMinDistance 0), so
    // leaving creation in `dateClick` as well would open two modals.
    selectable: this.canChange(),
    selectMirror: true,
    selectLongPressDelay: SELECT_LONG_PRESS_MS,
    select: (arg: DateSelectArg) => { this.onDateSelect(arg); },
    eventClick: (arg: any) => { this.onEventClick(arg); },
    eventDrop: (arg: any) => { this.onEventDrop(arg); },
    eventResize: (arg: any) => { this.onEventResize(arg); },
    eventContent: (arg: any) => {
      const isProposed = arg.event.extendedProps?.['state'] === 'proposed';
      const isLocked = arg.event.extendedProps?.['isLocked'] === true;
      if (!isProposed && !isLocked) return true;
      const escapedTitle = (arg.event.title as string)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const lockBadge = isLocked ? `<span class="lock-badge">🔒</span>` : '';
      let acceptBadge = '';
      if (isProposed) {
        const acc = arg.event.extendedProps?.['acceptanceCount'] ?? 0;
        const tot = arg.event.extendedProps?.['invitedCount'] ?? 0;
        acceptBadge = ` <span class="accept-badge">${acc}/${tot}</span>`;
      }
      return { html: `<div class="fc-event-title-container"><div class="fc-event-title">${lockBadge}${escapedTitle}${acceptBadge}</div></div>` };
    },
  }));

  /** the legacy year link the calendar was already positioned for (once per link, not per toggle) */
  private positionedYear: number | undefined;

  // whether the `poll` deep link has already opened its modal this session
  private pollOpened = false;
  private eventOpened = false;
  private courseAddOpened = false;

  // double-click tracking
  private lastClickDateStr: string | null = null;
  private lastClickTime = 0;

  // passing constants to the template
  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  private readonly platformId = inject(PLATFORM_ID);

  /** Below Ionic's sm breakpoint (576px), i.e. phones in portrait. */
  private readonly isSmallScreen = isBrowser(this.platformId) && window.innerWidth < 576;

  /** Coarse pointer = finger/stylus, i.e. phones and tablets. A touch laptop gets the swipe too,
   *  which is harmless — it keeps the toolbar arrows either way. */
  private readonly isTouchDevice = isBrowser(this.platformId) && window.matchMedia('(pointer: coarse)').matches;
  private swipeGesture?: Gesture;

  // filter row: shown by default from Ionic's sm breakpoint (576px), hidden on smaller screens.
  // Toggled via the context-menu 'toggleFilter' action.
  protected readonly showFilter = signal(isBrowser(this.platformId) && window.innerWidth >= 576);

  constructor() {
    this.handleGoogleSyncReturn();
    effect(() => this.store.setCalendarName(this.listId()));
    // 1.197: the store loads the months of the range on screen
    effect(() => this.store.setRange(this.isListView() ? this.listRange() : this.calendarRange() ?? this.listRange()));
    // an ion-infinite-scroll completes once the range it asked for is loaded
    effect(() => {
      const range = this.store.range();
      const pending = this.pendingInfinite;
      if (this.isLoading() || !pending) return;
      if (pending.range.from !== range.from || pending.range.to !== range.to) return;
      this.pendingInfinite = undefined;
      void pending.target.complete();
    });

    // Calendar view: create the FullCalendar host component dynamically so its @fullcalendar/*
    // value imports never join this component's static import graph (Pattern A, lazy-loading skill).
    effect(() => {
      const host = this.calendarHost();
      if (!isBrowser(this.platformId)) return;
      const ref = untracked(() => this.calendarRef());
      // The host lives inside `@if(isListView() === false)` and the `@else` of `isLoading()`.
      // Whenever that branch leaves the DOM (list view, a reload showing the spinner) Angular
      // destroys the host container AND the component created in it — the ref we hold is dead.
      // Drop it, otherwise the next host is never filled (white calendar after toggling views).
      if (!host) {
        if (ref) {
          ref.destroy();
          this.calendarRef.set(undefined);
        }
        return;
      }
      // `creating` closes the window the ref guard alone leaves open: between starting the import
      // and setting the ref, a second run would pass the guard and mount a second component.
      if (ref || this.creatingCalendar()) return;
      this.creatingCalendar.set(true);
      void (async () => {
        try {
          const { CaleventFullcalendarView } = await import('./calevent-fullcalendar-view');
          // The host may have left the DOM while the chunk was in flight: a component created
          // in a detached container would never be visible, yet the ref would block a remount.
          if (untracked(() => this.calendarHost()) !== host) return;
          const created = host.createComponent(CaleventFullcalendarView);
          created.setInput('options', untracked(() => this.calendarOptions()));
          // Run the first change-detection pass now, not on the next scheduled tick. FullCalendar's
          // OffscreenFragmentComponent appends its element to a detached fragment in ngAfterViewInit
          // and removes it unconditionally in ngOnDestroy: a component destroyed before its first
          // pass (branch toggled by a reload, page popped by the Ionic stack) throws NotFoundError
          // (Sentry SCS-AB, SCS-AC). We are outside CD here (after an await), so this is safe.
          created.changeDetectorRef.detectChanges();
          this.calendarRef.set(created);
        } finally {
          this.creatingCalendar.set(false);
        }
      })();
    });
    effect(() => {
      const ref = this.calendarRef();
      const options = this.calendarOptions();
      if (ref) ref.setInput('options', options);
    });
    inject(DestroyRef).onDestroy(() => this.calendarRef()?.destroy());

    // Calendar view on touch devices: swipe left/right to move one view interval — a week in
    // timeGridWeek, a month in dayGridMonth, a day in timeGridDay. `next()`/`prev()` already step by
    // the active view's interval, so this is the same navigation as the toolbar arrows.
    // Touch only: on a mouse a horizontal drag belongs to FullCalendar's event editing, and the
    // toolbar arrows are the obvious control there. FullCalendar requires a long press before it
    // starts a touch drag, so a quick swipe never steals an event drag.
    effect(() => {
      const el = this.calendarSwipeHost()?.nativeElement;
      // The host is inside `@if(isListView() === false)`: it disappears on every switch to the
      // list view, and the gesture bound to the dead element must go with it.
      this.swipeGesture?.destroy();
      this.swipeGesture = undefined;
      if (!el || !this.isTouchDevice) return;
      const gesture = createGesture({
        el,
        gestureName: 'calevent-calendar-swipe',
        direction: 'x',
        threshold: 15,
        // Leave the left edge to Ionic's swipe-back gesture.
        canStart: (detail) => detail.startX > SWIPE_EDGE_GUARD_PX,
        onMove: (detail) => {
          const follow = Math.max(-SWIPE_MAX_FOLLOW_PX, Math.min(SWIPE_MAX_FOLLOW_PX, detail.deltaX));
          el.style.transition = 'none';
          el.style.transform = `translateX(${follow}px)`;
        },
        onEnd: (detail) => {
          el.style.transition = 'transform 150ms ease-out';
          el.style.transform = '';
          if (Math.abs(detail.deltaX) < SWIPE_MIN_DISTANCE_PX) return;
          const api = this.calendarRef()?.instance.getApi();
          if (detail.deltaX < 0) api?.next();
          else api?.prev();
        },
      });
      gesture.enable(true);
      this.swipeGesture = gesture;
    });
    inject(DestroyRef).onDestroy(() => this.swipeGesture?.destroy());

    // List view: scroll to the first event that is today or in the future.
    effect(() => {
      const idx = this.scrollIndex();
      if (!this.isListView() || this.isLoading() || idx < 0) return;
      if (!isBrowser(this.platformId)) return;
      // once only: loading more must not throw the user back to today
      this.scrollTarget.set(undefined);
      setTimeout(() => {
        document.getElementById(`calevent-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 150);
    });

    // Calendar view: a legacy link to another year (/calevent/my/2027) opens the calendar in that
    // year's January — once per link, so a list→calendar toggle keeps today; otherwise FullCalendar
    // starts at today. Tests the parameter, not the default range (which starts in December in early January).
    effect(() => {
      if (!this.calendarRef()) return;
      const year = untracked(() => legacyYearToOpen(this.year(), new Date().getFullYear()));
      if (year === undefined || year === this.positionedYear) return;
      this.positionedYear = year;
      this.navigateCalendarTo(`${year}0101`);
    });

    // Deep link from the group chat: open the poll once, then strip the param so a back-navigation
    // does not reopen it.
    effect(() => {
      const seriesId = this.poll();
      if (!seriesId || this.pollOpened) return;
      this.pollOpened = true;
      untracked(() => this.openSchedulePoll(seriesId).then(() =>
        this.router.navigate([], { queryParams: { poll: null }, queryParamsHandling: 'merge', replaceUrl: true })));
    });

    // Deep link of a shared short link: open the event once, then strip the param. The store
    // reads the event by key rather than picking it out of the loaded list — the recipient's
    // filters and time window are not the sender's.
    effect(() => {
      const okey = this.event();
      if (!okey || this.eventOpened) return;
      // Links minted before 2026-11-07 (aliases are permanent) and older pushes point at
      // /calevent/all — the unfiltered tenant-wide view of the eventAdmins. Re-target them to 'my',
      // otherwise closing the modal leaves a member looking at every group's events.
      if (this.listId() === 'all') {
        untracked(() => this.router.navigate(['/calevent', 'my', this.contextMenuName()],
          { queryParams: { event: okey }, replaceUrl: true }));
        return;
      }
      this.eventOpened = true;
      untracked(() => this.store.viewByKey(okey).then(() =>
        this.router.navigate([], { queryParams: { event: null }, queryParamsHandling: 'merge', replaceUrl: true })));
    });

    // Deep link of the course table's «Serie hinzufügen»: open a new series of the course once, then strip the param.
    // Waits for the group's courses — they load once the calendar (and with it the group) is known.
    effect(() => {
      const courseKey = this.addCourse();
      // Ionic keeps this instance when the course table is left and entered again (views are keyed without query
      // params): the stripped param re-arms the link for the next «Serie hinzufügen»
      if (!courseKey) { this.courseAddOpened = false; return; }
      if (this.courseAddOpened) return;
      if (!this.store.groupCalendarId()) return;
      const courses = this.coursesResource.value();
      if (!courses) return;
      this.courseAddOpened = true;
      untracked(() => this.addCourseSeries(courseOfKey(courseKey, courses)).finally(() =>
        this.router.navigate([], { queryParams: { addCourse: null }, queryParamsHandling: 'merge', replaceUrl: true })));
    });
  }

  /**
   * Return from Google's consent page (spec 1.244): `?calsync=1#grant=<code>` or `?calsync=0`. The url is read
   * and cleared synchronously, so that the one-time grant does not stay in the address bar or the history.
   */
  private handleGoogleSyncReturn(): void {
    if (!isBrowser(this.platformId)) return;
    const ret = readGoogleSyncReturn(globalThis.location.search, globalThis.location.hash);
    if (ret.kind === 'none') return;
    // address bar + history entry only; no router navigation (Ionic could stack a second page instance)
    globalThis.history.replaceState(globalThis.history.state, '', globalThis.location.pathname);
    if (ret.kind === 'failed') {
      void this.i18nService.translateOnce(GOOGLE_SYNC_I18N_KEYS.connect_failed)
        .then(message => showToast(this.store.toastController, message));
      return;
    }
    // the modal finishes the connection, once the signed-in user is known
    const opened = effect(() => {
      if (!this.currentUser()) return;
      opened.destroy();
      untracked(() => void this.openGoogleSync(ret.grant));
    }, { injector: this.injector });
  }

  private async openGoogleSync(grant?: string): Promise<void> {
    const uid = this.currentUser()?.okey;
    if (!uid) return;
    await showGoogleCalendarSync(this.modalController, { syncId: `${uid}_${this.store.tenantId()}`, grant });
  }

  ngOnInit(): void {
    if (isBrowser(this.platformId)) {
      setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
    }
  }

  ionViewDidEnter(): void {
    if (!this.isListView()) {
      setTimeout(() => this.calendarRef()?.instance.getApi()?.updateSize(), 50);
    }
  }

  /******************************** setters (filter) ******************************************* */
  protected onSearchtermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected onTagSelected(tag: string): void {
    this.store.setSelectedTag(tag);
  }

  protected onTypeSelected(type: string): void {
    this.store.setSelectedCategory(type);
  }

  /******************************* range (1.197) *************************************** */
  protected loadEarlier(): void {
    this.listRange.update(range => extendRange(range, 'earlier', this.rangeStep()));
  }

  protected loadLater(): void {
    this.listRange.update(range => extendRange(range, 'later', this.rangeStep()));
  }

  protected onInfinite(event: Event): void {
    const target = event.target as HTMLIonInfiniteScrollElement;
    this.loadLater();
    this.pendingInfinite = { target, range: this.listRange() };
  }

  /** «Gehe zu Datum»: the picker returns 'yyyy-MM' (or a full ISO string). */
  protected onGotoMonth(value: string | string[] | null | undefined): void {
    const iso = Array.isArray(value) ? value[0] : value;
    this.gotoOpen.set(false);
    if (!iso || iso.length < 7) return;
    this.jumpTo(`${iso.slice(0, 4)}${iso.slice(5, 7)}01`);
  }

  /**
   * List view: a saved event outside the list range would seem lost (1.197) — a toast names its
   * date and offers to jump there. Stays until dismissed.
   */
  private async showSavedOutsideRange(event: CalEventModel | undefined): Promise<void> {
    if (!event?.startDate || !this.isListView() || isDateInRange(event.startDate, this.listRange())) return;
    const toast = await this.store.toastController.create({
      message: savedOutsideRangeMessage(this.store.i18n.saved_outside_range(), event.name, prettyFormatDate(event.startDate)),
      position: 'bottom',
      buttons: [
        { text: this.store.i18n.range_show(), handler: () => this.jumpTo(event.startDate) },
        { text: this.store.i18n.range_close(), role: 'cancel' },
      ],
    });
    await toast.present();
  }

  /** Show the given StoreDate: the list jumps to its month, the calendar navigates there. */
  protected jumpTo(date: string): void {
    if (!date || date.length < 8) return;
    if (this.isListView()) {
      const range = rangeStartingAt(date.slice(0, 6));
      this.listRange.set(range);
      this.scrollTarget.set(range.from);
    } else {
      this.navigateCalendarTo(date);
    }
  }

  /******************************* actions *************************************** */
  /**
   * This is the quick entry. It just takes the name of the event together with a date and optional time and adds it to the list.
   * @param eventName 
   */
  protected async quickEntry(okrQuickEntry: IonTextarea): Promise<void> {
    const calevent = newCalEvent(this.store.tenantId(), this.store.appStore.getCategory('calevent_type'));
    const calname = this.store.calendarName();
    if (!calname || calname === '') {
      error(undefined, 'CalEventList.quickEntry: missing calendar name');
      return;
    }
    // The view name ('all', 'my') is NOT a calendar key — normalise it the same way newModel()
    // does, or the event lands on a calendar nobody filters on. See resolveCalendars().
    calevent.calendars = resolveCalendars(calname, this.store.tenantId());
    const parts = parseEventString(okrQuickEntry.value?.trim() ?? '');
    if (!parts.startDate || parts.startDate === '') {
      error(this.store.toastController, this.store.i18n.quick_entry_date_missing());
      return;
    }
    calevent.startDate = parts.startDate;
    if (parts.startTime && parts.startTime.length === 4) {
      calevent.startTime = parts.startTime.substring(0, 2) + ':' + parts.startTime.substring(2, 4);
      calevent.endDate = calevent.startDate;
    } else {  // daily event, once, one day
      calevent.endDate = calevent.startDate;
      calevent.startTime = '';
      calevent.fullDay = true;
      calevent.durationMinutes = 1440;  // full day event
    }
    calevent.name = parts.name || '';
    const location = this.selectedQuickEntryLocation();
    calevent.locations = location ? [location] : [];
    this.selectedQuickEntryLocation.set(null);
    const person = this.selectedQuickEntryPerson();
    if (person) {
      const avatarInfo = getAvatarInfo(person, 'person');
      if (avatarInfo) {
        calevent.responsiblePersons = [avatarInfo];
      }
      this.selectedQuickEntryPerson.set(null);
    }
    await this.store.quickEntry(calevent);
    okrQuickEntry.value = '';
    this.quickEntryText.set('');
    if (!this.isListView()) this.navigateCalendarTo(calevent.startDate);
    else await this.showSavedOutsideRange(calevent);
  }

  protected clear(okrQuickEntry: IonTextarea): void {
    okrQuickEntry.value = '';
    this.quickEntryText.set('');
    this.selectedQuickEntryPerson.set(null);
    this.selectedQuickEntryLocation.set(null);
  }

  protected async onQuickEntryInput(textarea: IonTextarea): Promise<void> {
    this.quickEntryText.set(textarea.value ?? '');
    if (this.isSettingQuickEntryValue) return;
    const value = textarea.value ?? '';
    const trigger = this.quickEntryService.detectTrigger(value);
    if (!trigger) return;
    this.isSettingQuickEntryValue = true;
    try {
      if (trigger === 'person') {
        const person = await this.modelSelectService.selectPerson();
        if (person) {
          this.selectedQuickEntryPerson.set(person);
          textarea.value = this.quickEntryService.replaceToken(value, '@', `@${person.firstName} ${person.lastName}`);
        } else {
          textarea.value = value.slice(0, -1); // remove stray '@'
        }
      } else if (trigger === 'date') {
        const modal = await this.modalController.create({
          component: DateTimeSelectModal,
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<string>();
        if (role === 'confirm' && data) {
          const datePart = data.substring(0, 10); // 'yyyy-MM-dd'
          const viewDate = convertDateFormatToString(datePart, DateFormat.IsoDate, DateFormat.ViewDate);
          const timePart = data.length >= 16 ? data.substring(11, 16) : '00:00'; // 'HH:mm'
          const token = timePart === '00:00'
            ? viewDate
            : `${viewDate},${timePart.replace(':', '')}`;
          textarea.value = this.quickEntryService.replaceToken(value, '//', token);
        } else {
          textarea.value = value.slice(0, -2); // remove stray '//'
        }
      } else if (trigger === 'location') {
        const result = await this.modelSelectService.selectLocation('', true, false, true);
        if (result?.kind === 'predefined' || result?.kind === 'current') {
          this.selectedQuickEntryLocation.set(result.kind === 'predefined'
            ? locationToAvatar(result.location)
            : positionToLocationAvatar(result.latitude, result.longitude));
          textarea.value = this.quickEntryService.replaceToken(value, '!!', '');
        } else {
          textarea.value = value.slice(0, -2); // remove stray '!!'
        }
      }
    } finally {
      this.isSettingQuickEntryValue = false;
    }
  }

  /** The training courses of this group calendar (spec 1.132); nothing for any other calendar. */
  protected async openCourses(): Promise<void> {
    const groupKey = this.store.groupCalendarId();
    if (groupKey) await navigateByUrl(this.router, `/course/${groupKey}/all/c-courses`);
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch(selectedMethod) {
      case 'add': {
        if (this.isSubscribedCalendar()) break;   // the row is excluded too (excludedMenuNames)
        const isGrid = !this.isListView();
        const viewType = this.currentViewType();
        const created = await this.store.add(!this.canChange(), undefined, undefined, isGrid);
        if (isGrid && created) this.navigateCalendarTo(created.startDate, viewType);
        else await this.showSavedOutsideRange(created);
        break;
      }
      case 'exportRaw': await this.store.export("raw"); break;
      case 'exportIcs': {
        const cal = this.store.calendar();
        if (!cal) {
          error(undefined, 'all or my calendars can not be exported');
        } else {
          await this.calendarFeedService.addCalendarToCalendar(cal.okey, !!this.currentUser());
        }
        break;
      }
      case 'sync': {
        await showCalendarSync(this.modalController, {
          calendars: this.subscribableCalendars(),
          selected: this.store.calendar()?.okey ?? 'my',
        });
        break;
      }
      case 'googleSync': await this.openGoogleSync(); break;
      case 'subscribeExternal': await this.subscribeExternalCalendar(); break;
      case 'schedule':
        if (this.store.schedule() && !this.isSubscribedCalendar()) await this.openSchedulePoll('');   // schedule() = the group-calendar guard
        break;
      case 'courses': await this.openCourses(); break;   // the entry is hidden for every other calendar
      case 'checkDuplicates': await this.store.checkDuplicates(); break;
      case 'toggleFilter': this.showFilter.update(v => !v); break;
      case 'toggleArchived': this.store.toggleShowArchived(); break;
      default: error(undefined, `CalEventList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a CalEvent. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param calEvent 
   */
  protected async showActions(calEvent: CalEventModel): Promise<void> {
    if (!this.showMenu()) return;
    const label = formatDateTimeLabel(calEvent.startDate, calEvent.startTime, calEvent.durationMinutes);
    const actionSheetOptions = createActionSheetOptions(`${label} · ${calEvent.name}`);
    // «Einsatz erfassen» (spec 1.167 §7.3): the caller's agreements are read on the first sheet only, never with the list.
    // The sheet waits at most RECORD_WORK_WAIT_MS: on a slow or offline network it opens without the action, while the
    // read goes on in the background so the next sheet has it.
    // The event's invitations (lock / unlock) are read per sheet too, for organisers only, under the same limit.
    const timeout = new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), RECORD_WORK_WAIT_MS));
    const isExternal = isExternalCalevent(calEvent);
    const [work, invitations] = await Promise.all([
      isExternal ? undefined : Promise.race([this.store.recordWorkContext(calEvent), timeout]),
      this.canChange(calEvent) ? Promise.race([this.store.loadInvitationsOf(calEvent), timeout]) : undefined,
    ]);
    this.addActionSheetButtons(actionSheetOptions, calEvent, work, invitations);
    await this.executeActions(actionSheetOptions, calEvent, work);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param calEvent 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, calevent: CalEventModel, work?: RecordWorkContext, invitations: InvitationModel[] = []): void {
    // spec 1.240: an imported event is read-only — its own short sheet, nothing that writes or signs up
    if (isExternalCalevent(calevent)) {
      this.addExternalActionSheetButtons(actionSheetOptions);
      return;
    }
    // attendance actions (subscribe/unsubscribe) make no sense for past or cancelled events, nor
    // while the event itself is locked
    const showAttendance = !isAttendanceClosed(calevent);
    const canChange = this.canChange(calevent);

    // Anwesenheit: eine Regel statt zweier Zweige. Wer antworten darf, entscheidet die Reichweite
    // des Kalenders bzw. eine Einladung (canAttendCalevent) — nicht mehr, wo die Antwort liegt.
    const hasInvitation = this.store.invitations().some(inv => inv.caleventKey === calevent.okey);
    if (showAttendance && canAttendCalevent(calevent, hasInvitation, this.mayJoinOpen(calevent), isCaleventAttendee(calevent, this.currentUser()?.personKey))) {
      const state = getAttendanceState(calevent, this.currentUser()?.personKey ?? '');
      if (state !== 'accepted') {
        actionSheetOptions.buttons.push(createActionSheetButton('calevent.subscribe', this.store.i18n.invitation_subscribe(), this.imgixBaseUrl, 'checkbox-circle'));
      }
      if (state !== 'declined') {
        actionSheetOptions.buttons.push(createActionSheetButton('calevent.unsubscribe', this.store.i18n.invitation_unsubscribe(), this.imgixBaseUrl, 'cancel'));
      }
    }
    // Vollmacht (spec 1.180 §5.2): after my own entries, one pair per grantor — every check ran for the grantor
    for (const option of this.store.grantorAttendOptions(calevent)) {
      if (option.state !== 'accepted') {
        actionSheetOptions.buttons.push(createActionSheetButton(`${SUBSCRIBE_FOR}${option.key}`,
          fill(this.store.mandateI18n.attend_for(), { name: option.name }), this.imgixBaseUrl, 'checkbox-circle'));
      }
      if (option.state !== 'declined') {
        actionSheetOptions.buttons.push(createActionSheetButton(`${UNSUBSCRIBE_FOR}${option.key}`,
          fill(this.store.mandateI18n.unattend_for(), { name: option.name }), this.imgixBaseUrl, 'cancel'));
      }
    }

    // a trainer with an agreement active on the event's date records his work here (spec 1.167 §7.3)
    if (work) {
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.recordWork',
        work.entries.length > 0 ? this.store.i18n.work_edit() : this.store.i18n.work_record(), this.imgixBaseUrl, 'timer'));
    }

    // Einladen: eine Aktion. «Gruppenmitglieder einladen» ist entfallen — Mitglieder sehen den
    // Anlass ohnehin und melden sich selbst an; die Einladung ist fuer die, die er nicht erreicht
    // (Spec „Offene Anlaesse", Entscheidungen 7+10).
    if (canChange && showAttendance) {
      actionSheetOptions.buttons.push(createActionSheetDivider());
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.invitePersons', this.store.i18n.invite_persons(), this.imgixBaseUrl, 'person-add'));
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.inviteGuest', this.store.i18n.invite_guest(), this.imgixBaseUrl, 'mail'));
    }
    // freezing the responses stays available after the event too — the organiser usually locks
    // once the headcount is final, which is often on the day itself
    if (canChange && invitations.length > 0) {
      actionSheetOptions.buttons.push(this.store.areInvitationsLocked(invitations)
        ? createActionSheetButton('calevent.unlockInvitations', this.store.i18n.invitation_unlock(), this.imgixBaseUrl, 'lock-open')
        : createActionSheetButton('calevent.lockInvitations', this.store.i18n.invitation_lock(), this.imgixBaseUrl, 'lock-closed'));
    }
    // «Email Adressen kopieren»: organisers, eventAdmin, privileged only (see canCopyAttendeeEmails)
    if (this.canCopyAttendeeEmails(calevent) && Object.values(groupAttendeesForEmail(calevent)).some(g => g.length > 0)) {
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.copyAttendeeEmails', this.store.i18n.copy_emails(), this.imgixBaseUrl, 'email'));
    }
    // Show schedule-poll buttons for proposed events
    if (calevent.state === 'proposed') {
      actionSheetOptions.buttons.push(
        createActionSheetButton('calevent.viewSchedule', this.store.i18n.schedule_view(), this.imgixBaseUrl, 'list')
      );
      // the shortcut closes the poll on THIS date alone, which cannot express 'Mehrere Termine
      // festlegen' — such a poll is closed from the table, where several dates can be ticked
      if (canChange && !calevent.pollMultiSelect) {
        actionSheetOptions.buttons.push(
          createActionSheetButton('calevent.closeSchedule', this.store.i18n.schedule_close(), this.imgixBaseUrl, 'lock-closed')
        );
      }
    }
    // a live series: the tabular view answers every upcoming occurrence at once
    if (calevent.seriesId.length > 0 && calevent.state !== 'proposed' && showAttendance) {
      actionSheetOptions.buttons.push(
        createActionSheetButton('calevent.viewSeries', this.store.i18n.series_view(), this.imgixBaseUrl, 'list')
      );
    }

    // organiser actions: one entry; the how (view/call/email/chat) is picked in a follow-up sheet
    const hasOrganisers = this.otherOrganisers(calevent).length > 0;
    const hasGroupChat = !!this.store.chatGroupOf(calevent);
    // spec 1.184: «Online teilnehmen» while the join window is not over; before it opens the server says when
    const hasOnlineMeeting = !!getOfferedOnlineMeetingWindow(calevent, this.store.isOnlineMeetingEnabled(), getTodayStr(DateFormat.StoreDateTime));
    if (hasOrganisers || hasGroupChat || hasOnlineMeeting) actionSheetOptions.buttons.push(createActionSheetDivider());
    if (hasOnlineMeeting) {
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.onlineMeeting', this.store.i18n.online_join(), this.imgixBaseUrl, 'video'));
    }
    if (hasOrganisers) {
      actionSheetOptions.buttons.push(createActionSheetButton('organiser.contact', this.store.i18n.organiser_contact(), this.imgixBaseUrl, 'avatar-circle'));
    }
    if (hasGroupChat) {
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.groupChat', this.store.i18n.group_chat_open(), this.imgixBaseUrl, 'chatbubbles'));
    }

    actionSheetOptions.buttons.push(createActionSheetDivider());
    actionSheetOptions.buttons.push(createActionSheetButton('calevent.downloadIcs', this.store.i18n.download_ics(), this.imgixBaseUrl, 'calendar-number'));
    // No role gate: resolveAlias mints once per event and hands every later caller the same
    // code, so opening this to all registered users cannot grow the alias list per click.
    actionSheetOptions.buttons.push(createActionSheetButton('calevent.copyLink', this.store.i18n.copy_link(), this.imgixBaseUrl, 'link'));

    actionSheetOptions.buttons.push(createActionSheetDivider());
    actionSheetOptions.buttons.push(createActionSheetButton('calevent.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    if (canChange) {
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.copy', this.store.i18n.copy(), this.imgixBaseUrl, 'copy'));
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.cancelEvent', this.store.i18n.cancel_event(), this.imgixBaseUrl, 'cancel'));
      actionSheetOptions.buttons.push(createActionSheetButton('calevent.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
    // freezing the whole event (attendance + invitation responses) — organisers/eventAdmin only,
    // narrower than canChange (see canLockCalevent)
    if (this.canLockCalevent(calevent)) {
      actionSheetOptions.buttons.push(calevent.isLocked
        ? createActionSheetButton('calevent.unlock', this.store.i18n.unlock_label(), this.imgixBaseUrl, 'lock-open')
        : createActionSheetButton('calevent.lock', this.store.i18n.lock_label(), this.imgixBaseUrl, 'lock-closed'));
    }

    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (actionSheetOptions.buttons.length === 1) { // only cancel button
      actionSheetOptions.buttons = [];
    }
  }

  /**
   * The sheet of an event imported from a subscribed calendar (spec 1.240 §3.3): view, add to the own calendar (ICS)
   * and «Link kopieren» (it opens the read-only view). «Bearbeiten, Kopieren, Löschen, An-/Abmelden und Einladen
   * fehlen», and so do cancel, lock, invitation, series, poll, work, organiser and chat actions.
   */
  private addExternalActionSheetButtons(actionSheetOptions: ActionSheetOptions): void {
    actionSheetOptions.buttons.push(createActionSheetButton('calevent.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    actionSheetOptions.buttons.push(createActionSheetButton('calevent.downloadIcs', this.store.i18n.download_ics(), this.imgixBaseUrl, 'calendar-number'));
    actionSheetOptions.buttons.push(createActionSheetButton('calevent.copyLink', this.store.i18n.copy_link(), this.imgixBaseUrl, 'link'));
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param calEvent 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, calEvent: CalEventModel, work?: RecordWorkContext): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      const action = String(data.action ?? '');
      if (action.startsWith(SUBSCRIBE_FOR)) {
        await this.store.changeAttendanceFor(calEvent, action.substring(SUBSCRIBE_FOR.length), 'accepted');
        return;
      }
      if (action.startsWith(UNSUBSCRIBE_FOR)) {
        await this.store.changeAttendanceFor(calEvent, action.substring(UNSUBSCRIBE_FOR.length), 'declined');
        return;
      }
      switch (data.action) {
        case 'calevent.subscribe':
          await this.store.subscribe(calEvent);
          break;
        case 'calevent.unsubscribe':
          await this.store.unsubscribe(calEvent);
          break;
        case 'calevent.recordWork':
          if (work) await this.store.recordWork(calEvent, work);
          break;
        case 'calevent.downloadIcs':
          await this.calendarFeedService.addEventToCalendar(calEvent, !!this.currentUser());
        break;
        case 'calevent.copyLink':
          await this.store.copyLink(calEvent);
          break;
        case 'calevent.copyAttendeeEmails':
          await this.store.copyAttendeeEmails(calEvent);
          break;
        case 'calevent.delete': {
          const isGrid = !this.isListView();
          const viewType = this.currentViewType();
          const targetDate = calEvent.startDate;
          await this.store.delete(calEvent, false);
          if (isGrid) this.navigateCalendarTo(targetDate, viewType);
          break;
        }
        case 'calevent.view':
          await this.store.view(calEvent);
          break;
        case 'calevent.cancelEvent':
          await this.cancelEvent(calEvent);
          break;
        case 'calevent.edit': {
          const isGrid = !this.isListView();
          const viewType = this.currentViewType();
          const saved = await this.store.edit(calEvent, false, false, false, isGrid);
          // navigate to the date of the saved event (it may have been moved), fall back to the original date
          if (isGrid) this.navigateCalendarTo(saved?.startDate ?? calEvent.startDate, viewType);
          else await this.showSavedOutsideRange(saved);
          break;
        }
        case 'calevent.copy': {
          const isGrid = !this.isListView();
          const viewType = this.currentViewType();
          // a copy is a brand-new SINGLE event: drop identity, series membership, attendances and
          // the recurrence rule — keeping the periodicity would silently mass-create a second
          // series (or, with a repeat-until date already passed, create nothing at all).
          // The user can still turn the copy into a series in the modal.
          // The edit modal deep-clones its input, so a shallow copy is enough here.
          // A copy keeps the `courseKey` only for somebody who may create events of that course (the rules deny the
          // create otherwise) and only while the course is open (a locked one takes no new events, as in «Serie
          // hinzufügen»). For everybody else it is a plain group event.
          const course = courseOfKey(calEvent.courseKey, this.coursesResource.value() ?? []);
          const courseKey = course && !course.isLocked && this.isCourseEditor(course) ? course.okey : '';
          const copy: CalEventModel = { ...calEvent, okey: '', seriesId: '', attendees: [], periodicity: 'once', repeatUntilDate: DEFAULT_DATE, courseKey, ...resetActivity(), ...resetAttendance(), ...resetExternalOrigin() };
          const created = await this.store.edit(copy, true, false, true, isGrid);
          if (isGrid && created) this.navigateCalendarTo(created.startDate, viewType);
          else await this.showSavedOutsideRange(created);
          break;
        }
        case 'calevent.lockInvitations':
          await this.store.lockInvitations(calEvent, true);
          break;
        case 'calevent.unlockInvitations':
          await this.store.lockInvitations(calEvent, false);
          break;
        case 'calevent.invitePersons':
          await this.store.invitePersons(calEvent, false);
          break;
        case 'calevent.inviteGuest':
          await this.store.inviteGuest(calEvent);
          break;
        case 'calevent.viewSchedule':
          await this.openSchedulePoll(calEvent.seriesId);
          break;
        case 'calevent.viewSeries':
          await this.openSeriesAttendance(calEvent);
          break;
        case 'calevent.closeSchedule':
          await this.confirmCloseSchedule(calEvent);
          break;
        case 'organiser.contact':
          await this.contactOrganiser(calEvent);
          break;
        case 'calevent.groupChat':
          await this.store.openGroupChat(calEvent);
          break;
        case 'calevent.onlineMeeting':
          await this.store.joinOnlineMeeting(calEvent.okey);
          break;
        case 'calevent.lock':
          await this.store.toggleCaleventLock(calEvent, true);
          break;
        case 'calevent.unlock':
          await this.store.toggleCaleventLock(calEvent, false);
          break;
      }
    }
  }

  /**
   * Organiser/eventAdmin sets the cancellation message. A non-empty message cancels the event
   * (shown in red everywhere); clearing the text un-cancels it back to 'definitive'.
   */
  /**
   * May this user inform the participants (e.g. with a cancellation comment)?
   *
   * Deliberately NARROWER than `canChange`: organiser, eventAdmin, privileged or admin only.
   * Offering the prompt to anyone else would let them post as if speaking for the event.
   */
  private canInformParticipants(calevent: CalEventModel): boolean {
    const personKey = this.currentUser()?.personKey;
    if (personKey && calevent.responsiblePersons?.some(p => p.key === personKey)) return true;
    return this.hasRole('eventAdmin') || this.hasRole('privileged') || this.hasRole('admin');
  }

  /**
   * Who may copy the attendees' email addresses: the event's organisers (responsiblePersons),
   * eventAdmin and privileged. Deliberately not group admins or course trainers (unlike canChange):
   * a list of addresses leaves the app with the clipboard.
   */
  private canCopyAttendeeEmails(calevent: CalEventModel): boolean {
    if (this.hasRole('eventAdmin') || this.hasRole('privileged')) return true;
    const personKey = this.currentUser()?.personKey;
    return !!personKey && (calevent.responsiblePersons?.some(p => p.key === personKey) ?? false);
  }

  private async cancelEvent(calevent: CalEventModel): Promise<void> {
    // cancelling (or reinstating) an event of a locked course is denied by the rules like archiving it: say so first
    if (await this.store.refuseLockedCourse(courseKeysOf([calevent]), 'cancel')) return;
    const message = await okrPrompt(this.alertController, this.store.i18n.cancel_event(),
      this.store.i18n.cancel_event_placeholder(), this.store.i18n.ok(), this.store.i18n.cancel(), calevent.cancelMessage);
    if (message === undefined) return;
    const cancelMessage = message.trim();
    const updated: CalEventModel = { ...calevent, cancelMessage, state: cancelMessage ? 'cancelled' : 'definitive' };
    await this.store.update(updated, false, calevent);

    // A cancellation is exactly what participants need to hear. Offered, never automatic:
    // `cancelMessage` can be set quietly. Yes → a comment on the event, which the comment
    // trigger delivers by push/email (spec 1.73 §1).
    if (cancelMessage && this.canInformParticipants(updated)) {
      const label = formatDateTimeLabel(calevent.startDate, calevent.startTime, calevent.durationMinutes);
      const text = fill(this.store.i18n.cancel_event_intro(), { name: calevent.name, date: label, reason: cancelMessage });
      if (await confirm(this.alertController, this.store.i18n.cancel_event_inform(), this.store.i18n.ok(), this.store.i18n.cancel(), true)) {
        await this.store.postComment(updated, text);
      }
    }
  }

  /******************************* organiser actions *************************************** */

  /** The registered-visible contact data of an organiser (address-directory projection). */
  private organiserEmail(personKey: string): string {
    return this.store.appStore.getDirectoryEntry(`person.${personKey}`)?.favEmail ?? '';
  }

  private organiserPhone(personKey: string): string {
    return this.store.appStore.getDirectoryEntry(`person.${personKey}`)?.favPhone ?? '';
  }

  /** The event's responsible persons, without the current user (contacting yourself makes no sense). */
  private otherOrganisers(calevent: CalEventModel): AvatarInfo[] {
    const own = this.currentUser()?.personKey ?? '';
    return (calevent.responsiblePersons ?? []).filter(o => o.key !== own);
  }

  /**
   * Opens the organiser-contact modal: who (dropdown, first one preselected) and how
   * (view/call/email/chat) in one step, then runs the chosen action on the chosen person.
   */
  private async contactOrganiser(calevent: CalEventModel): Promise<void> {
    const organisers = this.otherOrganisers(calevent);
    if (organisers.length === 0) return;
    await this.store.appStore.loadDirectory(organisers.map(o => `person.${o.key}`));
    // resolved here, not in the modal: the directory lookup lives in the store, and call/email
    // must be offered per SELECTED organiser rather than 'anyone on the event has a number'
    const phones: Record<string, string> = {};
    const emails: Record<string, string> = {};
    for (const o of organisers) {
      phones[o.key] = this.organiserPhone(o.key);
      emails[o.key] = this.organiserEmail(o.key);
    }
    const modal = await this.modalController.create({
      component: OrganiserContactModal,
      // shrink-to-content: the body is one optional dropdown plus 2-4 action rows, and
      // 'modal-fixed-height' is on the fixed-size opt-out list (66% tall, mostly empty)
      componentProps: { organisers, i18n: this.store.i18n, phones, emails },
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<OrganiserContactResult>();
    if (role !== 'confirm' || !data) return;
    await this.organiserAction(data.action, data.organiser);
  }

  /** Runs an organiser action on the person picked in the contact modal. */
  private async organiserAction(action: OrganiserContactAction, organiser: AvatarInfo): Promise<void> {
    switch (action) {
      case 'view': await this.showPerson(organiser.key); break;
      case 'chat': await this.chatWith(organiser.key); break;
      case 'call': {
        const phone = this.organiserPhone(organiser.key);
        if (phone) await browseUrl(`tel:${phone}`);
        break;
      }
      case 'email': {
        const email = this.organiserEmail(organiser.key);
        if (email) await browseUrl(`mailto:${email}`);
        break;
      }
    }
  }

  /** Opens the person page. Navigation, not the PersonEditModal: importing @okr/subject-person-feature
   *  here would close a lib dependency cycle (person-feature -> … -> reservation-feature -> calendar-calevent-feature). */
  private async showPerson(personKey: string): Promise<void> {
    // the person page's close button calls AppNavigationService.back(), which pops the top entry and
    // navigates to the one below -> seed the history so that it returns to this calendar view.
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(`/person/${personKey}`);
    await navigateByUrl(this.router, `/person/${personKey}`);
  }

  /** Opens (or creates) the direct chat room with the given person — same flow as PersonStore.chat(). */
  private async chatWith(personKey: string): Promise<void> {
    // 1.107: while the chat is blocked, show the admin's message instead of trying
    if (this.store.isChatBlocked()) {
      await this.store.showChatBlockedNotice();
      return;
    }
    try {
      const matrix = await this.matrixChatService();
      await matrix.ensureInitialized();
      const room = await matrix.createDirectRoom(personKey);
      await navigateByUrl(this.router, '/private/chat/c-contentpage', { selectedRoom: room.roomId });
    } catch (err) {
      if (isChatBlockedError(err, this.store.isChatBlocked())) {
        await this.store.showChatBlockedNotice();
        return;
      }
      warn(`CalEventList.chatWith: could not open the direct chat with ${personKey}: ${err}`);
    }
  }

  private async openSchedulePoll(seriesId: string): Promise<void> {
    const { ScheduleModal } = await import('./schedule.modal');
    const modal = await this.modalController.create({
      component: ScheduleModal,
      // wide (the table needs the room) but shrink-to-content in height: a poll with three
      // members would otherwise sit in a box that is 80% of the viewport tall and mostly empty
      cssClass: 'modal-wide',
      // no injector: the modal has its own CalEventStore, so it outlives this page
      componentProps: { seriesId, calendarName: this.store.calendarName() },
    });
    await modal.present();
    await modal.onDidDismiss();
  }

  /**
   * Opens the tabular attendance view of a series. On close the list always returns to the calendar
   * on the week of the series' first upcoming occurrence — that is where the user's answers now sit.
   * The series is re-read afterwards so the target date reflects any answer just saved.
   */
  private async openSeriesAttendance(calevent: CalEventModel): Promise<void> {
    const { SeriesAttendanceModal } = await import('./series-attendance.modal');
    const modal = await this.modalController.create({
      component: SeriesAttendanceModal,
      cssClass: 'modal-wide',
      componentProps: { seriesId: calevent.seriesId },
      injector: this.injector,   // share CalEventList's CalEventStore instance with the root-injected modal
    });
    await modal.present();
    await modal.onDidDismiss();

    const series = await this.store.loadSeriesEvents(calevent.seriesId);
    const first = upcomingOccurrences(series)[0];
    this.onViewChange(false);
    this.navigateCalendarTo(first?.startDate ?? calevent.startDate, 'timeGridWeek');
  }

  private async confirmCloseSchedule(calevent: CalEventModel): Promise<void> {
    const formattedDate = convertDateFormatToString(calevent.startDate, DateFormat.StoreDate, DateFormat.ViewDate, false);
    const alert = await this.alertController.create({
      header: this.store.i18n.schedule_close(),
      message: this.store.i18n.schedule_close_message().replace('{date}', formattedDate),
      inputs: [{ name: 'authorMessage', type: 'textarea', placeholder: this.store.i18n.schedule_optional_message() }],
      buttons: [
        { text: this.store.i18n.cancel(), role: 'cancel' },
        {
          text: this.store.i18n.schedule_close(),
          handler: (data: { authorMessage?: string }) => {
            this.store.closeSchedule([calevent], data.authorMessage)
              .catch(err => {
                console.warn('confirmCloseSchedule: closeSchedule failed:', err);
                error(this.store.toastController, this.store.i18n.schedule_save_error());
              });
          },
        },
      ],
    });
    await alert.present();
  }

  /** Whether the filter row is currently visible. Public so a parent (group view) can reflect it in a hoisted toggle menu item. */
  public isFilterVisible(): boolean {
    return this.showFilter();
  }

  /** Flip between list and calendar view. Public so a parent toolbar (group view) can drive the hoisted toggle. */
  public toggleView(): void {
    this.onViewChange(!this.isListView());
  }

  protected onViewChange(showList: boolean): void {
    this.isListView.set(showList);
    if (showList === false) {
      // Need to update calendar size after it becomes visible
      setTimeout(() => {
        const calendarApi = this.calendarRef()?.instance.getApi();
        if (calendarApi) {
          calendarApi.updateSize();
        }
      }, 0);
    }
  }

  /**
   * Tap/click on empty grid. Navigation only — creating an event is `onDateSelect`'s job.
   * Keeping creation here would (a) open two modals on a mouse click, which also fires `select`,
   * and (b) swallow the second tap, so the drill-down below could never run for a user who may edit.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected onDateClick(arg: any): void {
    const now = Date.now();
    const dateStr = arg.dateStr as string;
    const calApi = this.calendarRef()?.instance.getApi();
    const currentView = calApi?.view.type;

    if (this.lastClickDateStr === dateStr && now - this.lastClickTime < 300) {
      this.lastClickDateStr = null;
      if (currentView === 'dayGridMonth') {
        calApi?.changeView('timeGridWeek', arg.date);
      } else if (currentView === 'timeGridWeek') {
        calApi?.changeView('timeGridDay', arg.date);
      }
      return;
    }

    this.lastClickDateStr = dateStr;
    this.lastClickTime = now;
  }

  /**
   * A span drag-selected on empty grid — long press then drag on touch, click-drag with a mouse.
   * Opens the create modal prefilled with exactly that span, so the length is expressed with the
   * finger instead of in the form.
   */
  protected async onDateSelect(arg: DateSelectArg): Promise<void> {
    const calApi = this.calendarRef()?.instance.getApi();
    const viewType = calApi?.view.type;
    // Drop the highlight now: the modal covers the grid, and a stale selection would survive it.
    calApi?.unselect();
    if (!this.canChange()) return;

    const { start, end } = arg;
    const startDate = formatPattern(start, DateFormat.StoreDate);

    if (arg.allDay) {
      // dayGridMonth: `end` is exclusive — the day AFTER the last selected one. The span lives in
      // `endDate`; `durationMinutes` stays 1440, because its Vest validation caps it at one day.
      const lastDay = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
      const created = await this.store.add(false, startDate, undefined, true, {
        fullDay: true,
        endDate: formatPattern(lastDay, DateFormat.StoreDate),
        durationMinutes: 1440,
      });
      this.navigateCalendarTo(created?.startDate ?? startDate, viewType);
      return;
    }

    // A one-slot span is a plain click, not a drag — keep the model's 60min default rather than
    // silently shrinking every click-created event to the 30min slot height.
    const minutes = Math.round((end.getTime() - start.getTime()) / 60000);
    const patch = minutes > SINGLE_SLOT_MINUTES ? { durationMinutes: Math.min(minutes, 1440) } : undefined;
    const created = await this.store.add(false, startDate, formatPattern(start, 'HH:mm'), true, patch);
    this.navigateCalendarTo(created?.startDate ?? startDate, viewType);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async onEventDrop(arg: any): Promise<void> {
    if (!this.canChange()) { arg.revert(); return; }
    const eventKey = arg.event.extendedProps?.eventKey as string;
    if (!eventKey) { arg.revert(); return; }
    const calevent = this.filteredCalEvents().find(e => e.okey === eventKey);
    // per event too: an imported event (spec 1.240) or one of another organiser must not move
    if (!calevent || !this.canChange(calevent)) { arg.revert(); return; }
    const start = arg.event.start as Date;
    const newStartDate = formatPattern(start, DateFormat.StoreDate);
    const updated: CalEventModel = { ...calevent, startDate: newStartDate, endDate: shiftCaleventEndDate(calevent, newStartDate), startTime: formatPattern(start, 'HH:mm') };
    const saved = await this.store.update(updated, false, calevent);
    if (!saved) arg.revert();
    else this.navigateCalendarTo(newStartDate);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async onEventResize(arg: any): Promise<void> {
    const eventKey = arg.event.extendedProps?.eventKey as string;
    if (!eventKey) { arg.revert(); return; }
    const calevent = this.filteredCalEvents().find(e => e.okey === eventKey);
    if (!calevent || !this.canChange(calevent)) { arg.revert(); return; }
    const start = arg.event.start as Date;
    const end = arg.event.end as Date;
    const durationMinutes = Math.round((end.getTime() - start.getTime()) / 60000);
    const newStartDate = formatPattern(start, DateFormat.StoreDate);
    const updated: CalEventModel = { ...calevent, startDate: newStartDate, startTime: formatPattern(start, 'HH:mm'), endDate: formatPattern(end, DateFormat.StoreDate), durationMinutes };
    const saved = await this.store.update(updated, false, calevent);
    if (!saved) arg.revert();
    else this.navigateCalendarTo(newStartDate);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public async onEventClick(arg: any) {
    const eventKey = arg.event.extendedProps.eventKey as string;
    debugData<string>('CaleventList.onEventClick: event selected: ', eventKey, this.currentUser());
    const calevents = this.filteredCalEvents();
    const calevent = calevents.find(e => e.okey === eventKey);
    if (calevent) {
      await this.showActions(calevent);
    } else {
      warn('CalEventList.onEventClick: calEvent ' + eventKey + ' not found');
    }
  }

  /******************************* helpers *************************************** */

  private viewLabel(viewType: string): string {
    switch (viewType) {
      case 'dayGridMonth': return this.store.i18n.cal_month();
      case 'timeGridDay':  return this.store.i18n.cal_day();
      default:             return this.store.i18n.cal_week();
    }
  }

  /** Tag -> Woche -> Monat -> Tag, staying on the date currently shown. */
  private cycleView(): void {
    const api = this.calendarRef()?.instance.getApi();
    if (!api) return;
    const next: Record<string, string> = { timeGridDay: 'timeGridWeek', timeGridWeek: 'dayGridMonth', dayGridMonth: 'timeGridDay' };
    api.changeView(next[api.view.type] ?? 'timeGridWeek', api.getDate());
  }

  /** The FullCalendar view the user is currently on ('timeGridWeek', 'dayGridMonth', …). */
  private currentViewType(): string | undefined {
    return this.calendarRef()?.instance.getApi()?.view.type;
  }

  /** Navigate the FullCalendar to the period containing the given storeDate (YYYYMMDD), restoring
   *  the view the user came from (a click may have switched week -> day while the modal opened).
   *  Uses a 300ms delay to let the post-save reload complete before navigating. */
  private navigateCalendarTo(storeDate: string, viewType?: string): void {
    if (!storeDate || storeDate.length < 8) return;
    const iso = `${storeDate.slice(0,4)}-${storeDate.slice(4,6)}-${storeDate.slice(6,8)}`;
    setTimeout(() => {
      const api = this.calendarRef()?.instance.getApi();
      if (!api) return;
      if (viewType && viewType !== api.view.type) api.changeView(viewType, iso);
      else api.gotoDate(iso);
    }, 300);
  }

  protected hasRole(role: RoleName | undefined): boolean {
    return hasRole(role, this.currentUser());
  }

  /**
   * Attendance state of the current user for the given event — read from the attendees list, which
   * since 2026-09 is the only place an answer lives, for members and invitees alike
   * (Spec „Offene Anlaesse", Entscheidung 3).
   *
   * Falls back to 'invited' (the '?' icon) while the user has not answered yet but still could, and
   * to undefined when An-/Abmeldung is not possible at all (past event, or one outside the reach of
   * its calendar without an invitation) — the list then shows the 'remove' icon.
   */
  protected attendanceState(event: CalEventModel): AttendanceState | undefined {
    const hasInvitation = this.store.invitations().some(inv => inv.caleventKey === event.okey);
    const state = getAttendanceState(event, this.currentUser()?.personKey ?? '');
    if (!state) return canAttendCalevent(event, hasInvitation, this.mayJoinOpen(event), isCaleventAttendee(event, this.currentUser()?.personKey)) ? 'invited' : undefined;
    return state === 'accepted' || state === 'declined' ? state : 'invited';
  }

  /**
   * Whether the current user is let into this event's open sign-up. Only a group calendar narrows
   * it, and then to that group's members — see `mayJoinOpenCalevent`.
   */
  protected mayJoinOpen(event: CalEventModel): boolean {
    return mayJoinOpenCalevent(event.calendars, this.store.groupCalendarKeys(), this.store.calendarsOfCurrentUser());
  }

  protected cycleAttendanceFilter(): void {
    const values: AttendanceFilter[] = ['all', 'accepted', 'declined', 'invited'];
    this.attendanceFilter.update(current => values[(values.indexOf(current) + 1) % values.length]);
  }

  protected getAttendanceIcon = getAttendanceIcon;
  protected getAttendanceColor = getAttendanceColor;

  /**
   * Whether the user is an editor of this course in the sense of the rules (spec 1.132 §6.1): trainer or responsible
   * person of it, admin of its group, eventAdmin or privileged. Mirrors `courseEditor()` in firestore.rules.
   */
  private isCourseEditor(course: CourseModel | undefined): boolean {
    if (!course) return false;
    if (this.hasRole('eventAdmin') || this.hasRole('privileged')) return true;
    const personKey = this.currentUser()?.personKey;
    if (!personKey) return false;
    return isAdminMember(this.store.appStore.getGroup(course.groupKey), personKey)
      || isCourseTrainerFor({ courseKey: course.okey }, [course], personKey);
  }

  /** A new series of the course, as the course table's «Serie hinzufügen» asks for it. */
  private async addCourseSeries(course: CourseModel | undefined): Promise<void> {
    // a key that names no course of this group (stale link, other group): nothing to add to; nor to a subscribed calendar
    if (!course || this.isSubscribedCalendar()) return;
    if (course.isLocked) {
      await confirm(this.alertController, this.store.i18n.courses_locked_add(), this.store.i18n.ok(), '');
      return;
    }
    // a series outside the course period would belong to no session of it
    if (isCourseOver(course, getTodayStr())) {
      await confirm(this.alertController, this.store.i18n.courses_over(), this.store.i18n.ok(), '');
      return;
    }
    // readOnly = no course editor: the store explains that the user may not create events here
    const readOnly = !this.isCourseEditor(course);
    const isGrid = !this.isListView();
    const viewType = this.currentViewType();
    const created = await this.store.add(readOnly, undefined, undefined, isGrid, courseSeriesPatch(course, getTodayStr()));
    if (isGrid && created) this.navigateCalendarTo(created.startDate, viewType);
    else await this.showSavedOutsideRange(created);
  }

  /**
   * CalendarEvents may be created, changed or deleted by the following users:
   * - a trainer of the course the calevent belongs to (spec 1.132 §6), for events of THAT course only
   *   (a new event is created through the course table, which presets the `courseKey`)
   * - user has role eventAdmin or privileged
   * - user is responsiblePerson of the calevent
   * - if calevent is part of a group calendar: user is admin of that group
   * @param calevent 
   * @returns 
   */
  public canChange(calevent?: CalEventModel): boolean {
    // spec 1.240 (Ruling 22): a subscribed calendar mirrors its feed — nobody creates events in it. This one gate hides
    // quick entry and FullCalendar's select, stops onDateSelect and the drag of an event (both ask without an event).
    if (!calevent && this.isSubscribedCalendar()) return false;
    // 0) personal calendar: any registered user may create an event there. Per-event rights still
    //    come from step 3 (responsiblePersons), so an invitee stays read-only on someone else's event.
    if (this.isPersonalCalendar() && !calevent) return true;
    const personKey = this.currentUser()?.personKey;

    // course trainer (events of a course the person trains; a foreign/missing `courseKey` is not covered),
    // group calendar admin (owner = `group.<key>`) and responsible person need a personKey
    let isCourseTrainer = false;
    let isCalendarGroupAdmin = false;
    let isResponsible = false;
    if (personKey && calevent) {
      isCourseTrainer = isCourseTrainerFor(calevent, this.coursesResource.value() ?? [], personKey);
      const allCalendars = this.store.calendarsResource.value() ?? [];
      isCalendarGroupAdmin = calevent.calendars.some(calKey => {
        const cal = allCalendars.find(c => c.okey === calKey);
        return !!cal?.owner?.startsWith('group.') && isAdminMember(this.store.appStore.getGroup(cal.owner.substring(6)), personKey);
      });
      isResponsible = !!calevent.responsiblePersons?.some(p => p.key === personKey);
    }

    return mayChangeCalevent({
      isEventAdmin: this.hasRole('eventAdmin'),
      isPrivileged: this.hasRole('privileged'),
      isPageGroupAdmin: !!this.groupAdmin(),
      isCalendarGroupAdmin,
      isCourseTrainer,
      isResponsible,
      isExternal: isExternalCalevent(calevent),
    });
  }

  /**
   * Who may lock/unlock a calevent. Deliberately NARROWER than {@link canChange}: freezing
   * attendance/invitations is reserved for the event's own organisers and eventAdmin — privileged
   * and group-admin do not automatically get it.
   */
  private canLockCalevent(calevent: CalEventModel): boolean {
    // an imported event is written only by the sync (spec 1.240): nothing to lock
    if (isExternalCalevent(calevent)) return false;
    if (this.hasRole('eventAdmin')) return true;
    const personKey = this.currentUser()?.personKey;
    if (!personKey) return false;
    return calevent.responsiblePersons?.some(p => p.key === personKey) ?? false;
  }

  /* ---------------------------------------------------------------------------------- external calendar (spec 1.240) */

  /** The subscribed calendar this list shows, if it is one. */
  protected readonly externalCalendar = computed(() => {
    const cal = this.store.calendar();
    return cal && isExternalCalendar(cal) ? cal : undefined;
  });
  private readonly isSubscribedCalendar = computed(() => !!this.externalCalendar());
  /** A refresh or unsubscribe callable is running. */
  protected readonly externalBusy = signal(false);
  private readonly externalErrorTexts = this.store.i18nService.translateAll(EXTERNAL_CALENDAR_ERROR_KEYS);

  /**
   * Mirrors the server's `mayManageExternalCalendar` (E6): admin / privileged for every subscribed calendar, the
   * group's admin for a group-owned one.
   */
  protected readonly canManageExternalCalendar = computed(() => {
    if (this.hasRole('admin') || this.hasRole('privileged')) return true;
    const owner = this.externalCalendar()?.owner ?? '';
    const personKey = this.currentUser()?.personKey;
    return owner.startsWith('group.') && isAdminMember(this.store.appStore.getGroup(owner.substring(6)), personKey);
  });

  /**
   * «Externen Kalender abonnieren»: the tenant for admin / privileged, plus every group the user administers. Without
   * any owner the modal does not open — the callable would refuse every choice.
   */
  private async subscribeExternalCalendar(): Promise<void> {
    const personKey = this.currentUser()?.personKey;
    const adminGroups = personKey
      ? this.store.appStore.allGroups().filter(g => isAdminMember(g, personKey)).map(g => ({ key: g.okey, name: g.name }))
      : [];
    const owners = externalCalendarOwners(this.hasRole('admin') || this.hasRole('privileged'), this.store.externalI18n.owner_tenant(), adminGroups);
    if (owners.length === 0) {
      await showToast(this.store.toastController, this.store.externalI18n.no_owner());
      return;
    }
    const result = await showExternalCalendarSubscribe(this.modalController, { owners });
    if (result) await navigateByUrl(this.router, `/calevent/${result.calendarKey}/c-calevents`);
  }

  /** «Jetzt aktualisieren»: only through the callable, never a client write of the calendar. */
  protected async refreshExternalCalendar(calendarKey: string): Promise<void> {
    if (this.externalBusy()) return;
    this.externalBusy.set(true);
    try {
      const result = await this.externalCalendarService.refresh(calendarKey);
      await showToast(this.store.toastController, fill(this.store.externalI18n.refresh_done(), { count: result.written }));
    } catch (err) {
      await showToast(this.store.toastController, this.externalErrorTexts[externalCalendarErrorCode(err)]());
    } finally {
      this.externalBusy.set(false);
    }
  }

  /** «Abo beenden»: the callable archives the calendar and its imported events; the list then moves to all calendars. */
  protected async unsubscribeExternalCalendar(calendarKey: string): Promise<void> {
    if (this.externalBusy()) return;
    const i18n = this.store.externalI18n;
    if (!await confirm(this.alertController, i18n.unsubscribe_confirm(), i18n.unsubscribe(), this.store.i18n.cancel(), true)) return;
    this.externalBusy.set(true);
    try {
      await this.externalCalendarService.unsubscribe(calendarKey);
      await showToast(this.store.toastController, i18n.unsubscribe_done());
      await navigateByUrl(this.router, '/calevent/all/c-calevents');
    } catch (err) {
      await showToast(this.store.toastController, this.externalErrorTexts[externalCalendarErrorCode(err)]());
    } finally {
      this.externalBusy.set(false);
    }
  }
}
