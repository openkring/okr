import { Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { map, of, switchMap } from 'rxjs';
import { IonAccordionGroup, IonCard, IonCardContent, IonContent, IonIcon, IonItem, IonLabel, ModalController } from '@ionic/angular';

import { CalEventModel, CalEventModelName, CategoryListModel, LocationModel } from '@okr/shared-models';
import { Header } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { addTime, convertDateFormatToString, DateFormat, getTodayStr, getEventLocationKey, getEventLocationName, getWeekdayI18nKey, getSafeLinkUrl, hasRole, getCaleventLastDay, fill, isExternalCalevent } from '@okr/shared-util-core';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';

import { DocumentsAccordion } from '@okr/content-document-feature';
import { CommentsAccordion } from '@okr/comment-feature';
import { AvatarDisplay } from '@okr/avatar-ui';

import { CALEVENT_I18N_KEYS, CaleventI18n, EXTERNAL_CALENDAR_I18N_KEYS, ExternalCalendarI18n, getOfferedOnlineMeetingWindow, isTripCalevent } from '@okr/calendar-calevent-util';
import { OnlineMeetingButton } from '@okr/calendar-calevent-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

import { LocationService } from '@okr/location-data-access';
import { TransitConnections } from '@okr/mobility-transit-feature';
import { isVideoEnabledIn } from '@okr/video-util';
import { TRANSIT_I18N_KEYS, eventTransitTimes, locationPoint } from '@okr/mobility-transit-util';

import { AttendeesAccordion } from './attendees-accordion';

function storeToView(d: string): string {
  return convertDateFormatToString(d, DateFormat.StoreDate, DateFormat.ViewDate, false);
}

@Component({
  selector: 'okr-calevent-view-modal',
  standalone: true,
  imports: [
    SvgIconPipe,
    Header, AvatarDisplay, OnlineMeetingButton, DocumentsAccordion, CommentsAccordion, AttendeesAccordion, TransitConnections,
    IonContent, IonCard, IonCardContent, IonAccordionGroup, IonItem, IonLabel, IonIcon,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .view-label { font-size: 0.9rem; color: var(--ion-color-medium); margin-bottom: 2px; }
    .view-value { font-size: 1rem; margin-bottom: 8px; }
    ion-item { --padding-start: 0; --inner-padding-end: 0; }
    .responsible-row { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; padding: 4px 0; }
    .responsible-name { font-size: 0.9rem; }
    ion-card.cancel-banner { background: var(--ion-color-danger); color: var(--ion-color-danger-contrast); }
    .cancel-title { font-weight: 600; margin: 0 0 4px; }
    .cancel-message { margin: 0; white-space: pre-wrap; }
    ion-card.lock-banner { background: var(--ion-color-warning); color: var(--ion-color-warning-contrast); }
    .lock-banner ion-card-content { display: flex; align-items: center; gap: 10px; }
    .lock-banner ion-icon { font-size: 20px; flex: 0 0 auto; }
    .lock-title { font-weight: 600; margin: 0; }
    .external-hint { display: flex; align-items: center; gap: 10px; color: var(--ion-color-medium-shade); }
    .external-hint ion-icon { font-size: 20px; flex: 0 0 auto; }
    .external-hint p { margin: 0; }
  `],
  template: `
    <okr-header [i18n]="{ title: calevent().name }" [isModal]="true" />

    <ion-content class="ion-padding">
      <!-- spec 1.240 §3.3: an imported event is read-only; it says where it comes from -->
      @if(isExternal()) {
        <ion-card>
          <ion-card-content class="external-hint">
            <ion-icon src="{{ 'sync' | svgIcon }}" />
            <p>{{ externalHint() }}</p>
          </ion-card-content>
        </ion-card>
      }
      @if(calevent().isLocked) {
        <ion-card class="lock-banner">
          <ion-card-content>
            <ion-icon src="{{ 'lock-closed' | svgIcon }}" />
            <p class="lock-title">{{ i18n.locked_banner() }}</p>
          </ion-card-content>
        </ion-card>
      }
      @if(calevent().state === 'cancelled') {
        <ion-card class="cancel-banner">
          <ion-card-content>
            <p class="cancel-title">{{ i18n.cancel_event_banner() }}</p>
            <p class="cancel-message">{{ calevent().cancelMessage }}</p>
          </ion-card-content>
        </ion-card>
      }
      <ion-card>
        <ion-card-content>

            <!-- Date / time line -->
            <ion-item lines="none">
                <ion-icon slot="start" src="{{'calendar' | svgIcon}}" />
                <ion-label>
                <p class="view-label">{{ i18n.date() }}</p>
                <p class="view-value">{{ dateLabel() }}</p>
                </ion-label>
            </ion-item>

            <!-- Repeating series -->
            @if(periodicityLabel()) {
                <ion-item lines="none">
                <ion-icon slot="start" src="{{'repeat' | svgIcon}}" />
                <ion-label>
                    <p class="view-label">{{ i18n.periodicity_name() }}</p>
                    <p class="view-value">{{ periodicityLabel() }} {{ until() }}</p>
                </ion-label>
                </ion-item>
            }

            <!-- Location -->
            @if(locationName()) {
                <ion-item lines="none">
                <ion-icon slot="start" src="{{'location' | svgIcon}}" />
                <ion-label>
                    <p class="view-label">{{ i18n.location() }}</p>
                    <p class="view-value">{{ locationName() }}</p>
                </ion-label>
                </ion-item>
            }

            <!-- Responsible persons -->
            @if(calevent().responsiblePersons.length) {
                <ion-item lines="none">
                <ion-icon slot="start" src="{{'person' | svgIcon}}" />
                <ion-label>
                    <p class="view-label">{{ i18n.responsible() }}</p>
                    <div class="responsible-row">
                      @for(person of responsiblePersons(); track $index) {
                        <okr-avatar-display [avatars]="person" [showName]="true" />
                      }
                    </div>
                </ion-label>
                </ion-item>
            }

            <!-- Description / notes: internal data, not shown to plain registered users -->
            @if(calevent().description && expertMode()) {
                <ion-item lines="none">
                <ion-icon slot="start" src="{{'text' | svgIcon}}" />
                <ion-label class="ion-text-wrap">
                    <p class="view-label">{{ i18n.description() }}</p>
                    <p class="view-value">{{ calevent().description }}</p>
                </ion-label>
                </ion-item>
            }

            <!-- URL -->
            <!-- only http(s): ion-item's href bypasses Angular's URL sanitizer -->
            @if(safeUrl(); as url) {
                <ion-item lines="none" [href]="url" target="_blank" rel="noopener noreferrer">
                <ion-icon slot="start" src="{{'link' | svgIcon}}" />
                <ion-label>
                    <p class="view-label">{{ i18n.url() }}</p>
                    <p class="view-value">{{ urlLabel() }}</p>
                </ion-label>
                </ion-item>
            }

            <!-- spec 1.184: «Online teilnehmen»; hidden once the join window is over -->
            @if(onlineMeetingWindow(); as window) {
                <okr-online-meeting-button [window]="window" [now]="now()" [i18n]="i18n" (join)="joinOnlineMeeting()" />
            }

        </ion-card-content>
      </ion-card>

      <!-- Getting there (spec 1.131 §4.2): nothing loads or is requested until the row is tapped -->
      @if(transit(); as t) {
        <ion-card>
          <ion-card-content>
            @defer (on interaction) {
              <okr-transit-connections [destination]="t.destination" [at]="t.at" anchor="arriveBy"
                [allowReturn]="!!t.returnAt" [returnAt]="t.returnAt" />
            } @placeholder {
              <ion-item lines="none" button="true" [detail]="true">
                <ion-icon slot="start" src="{{'map' | svgIcon}}" />
                <ion-label>{{ transitI18n.title() }}</ion-label>
              </ion-item>
            }
          </ion-card-content>
        </ion-card>
      }

      <!-- Accordions: an imported event has no attendees, documents or comments (spec 1.240 §3.3) -->
      @if(calevent().okey && !isExternal()) {
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <!-- the attendees accordion is the one the user came for; documents stay collapsed.
                 Eine Liste fuer alle: Mitglieder wie Eingeladene stehen seit 2026-09 in
                 calevent.attendees, Eingeladene mit dem Zustand 'invited'. -->
            <ion-accordion-group value="attendees">
              <okr-attendees-accordion [calevent]="calevent()" [currentUser]="appStore.currentUser()" [readOnly]="true" [canAnswer]="canAnswer()" [offerGrantorRows]="true" />
              <!-- documents: only the organiser (edit modal) may add/delete; commenting is open to every registered user -->
              <okr-documents-accordion [parentKey]="parentKey()" [readOnly]="true" />
              <okr-comments-accordion [parentKey]="parentKey()" [readOnly]="false" />
            </ion-accordion-group>
          </ion-card-content>
        </ion-card>
      }

      @if(showGroupChat()) {
        <ion-card>
          <ion-card-content>
            <ion-item lines="none" button="true" [detail]="true" (click)="openGroupChat()">
              <ion-icon slot="start" src="{{'chatbubbles' | svgIcon}}" />
              <ion-label>{{ i18n.group_chat_open() }}</ion-label>
            </ion-item>
          </ion-card-content>
        </ion-card>
      }

    </ion-content>
  `
})
export class CalEventViewModal {
  private readonly modalController = inject(ModalController);
  protected readonly appStore = inject(AppStore);
  protected readonly i18n = inject(I18nService).translateAll(CALEVENT_I18N_KEYS) as CaleventI18n;

  // inputs (keep signature identical so all callers continue to work unchanged)
  public calevent = input.required<CalEventModel>();
  public periodicities = input.required<CategoryListModel>();
  public locale = input.required<string>();
  /** Set by the store, which also navigates: this modal must not import it. */
  public showGroupChat = input(false);
  /** Set by the store (`canAttendCalevent` needs its calendars and invitations): offers the first answer. */
  public canAnswer = input(false);
  /** Set by the store for an imported event (spec 1.240): the name of its subscribed calendar. */
  public externalCalendarName = input('');

  private readonly externalI18n = inject(I18nService).translateAll(EXTERNAL_CALENDAR_I18N_KEYS) as ExternalCalendarI18n;
  protected readonly isExternal = computed(() => isExternalCalevent(this.calevent()));
  protected readonly externalHint = computed(() => fill(this.externalI18n.from_calendar(), { name: this.externalCalendarName() }).trim());

  protected readonly parentKey = computed(() => `${CalEventModelName}.${this.calevent().okey}`);

  private readonly locationService = inject(LocationService);
  protected readonly transitI18n = inject(I18nService).translateAll(TRANSIT_I18N_KEYS);
  protected readonly locationName = computed(() => getEventLocationName(this.calevent()));
  /** Empty for a free-text location: only a location document has coordinates for the connections. */
  private readonly locationOkey = computed(() => getEventLocationKey(this.calevent()));
  private readonly location = toSignal(
    toObservable(this.locationOkey).pipe(
      switchMap((okey) => (okey ? this.locationService.read(okey) : of(undefined))),
      map((l): LocationModel | undefined => l ?? undefined),
    ),
    { initialValue: undefined },
  );
  /**
   * Connections to the event: only for an upcoming event that takes place, at a location with coordinates. The
   * occurrence being viewed supplies the date, so a series shows the right day. A trip event is the journey
   * itself, so it gets no «Anreise» block (spec 1.162).
   */
  protected readonly transit = computed(() => {
    const e = this.calevent();
    if (isTripCalevent(e)) return undefined;
    const destination = this.location();
    if (e.state === 'cancelled' || !destination || !locationPoint(destination)) return undefined;
    const times = eventTransitTimes(e);
    return times ? { destination, ...times } : undefined;
  });
  /** one single-element array per person, so each avatar is rendered with its name on its own line */
  protected readonly responsiblePersons = computed(() => this.calevent().responsiblePersons.map(p => [p]));
  /** the link text: the label if set, else the raw url */
  protected readonly urlLabel = computed(() => this.calevent().urlLabel || this.calevent().url);
  protected readonly safeUrl = computed(() => getSafeLinkUrl(this.calevent().url));
  protected readonly expertMode = computed(() => hasRole('admin', this.appStore.currentUser()));

  /** device clock as StoreDateTime, ticking every 30 s so the join button opens on time (spec 1.184) */
  protected readonly now = signal(getTodayStr(DateFormat.StoreDateTime));
  protected readonly onlineMeetingWindow = computed(() => getOfferedOnlineMeetingWindow(
    this.calevent(), isVideoEnabledIn(this.appStore.appConfig()?.enabledFeatures), this.now()));

  constructor() {
    const timer = setInterval(() => this.now.set(getTodayStr(DateFormat.StoreDateTime)), 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private get wdAbbr() {
    return {
      monday:    this.i18n.wda_monday,
      tuesday:   this.i18n.wda_tuesday,
      wednesday: this.i18n.wda_wednesday,
      thursday:  this.i18n.wda_thursday,
      friday:    this.i18n.wda_friday,
      saturday:  this.i18n.wda_saturday,
      sunday:    this.i18n.wda_sunday,
    };
  }

  private get periodicity() {
    return {
      daily:     this.i18n.periodicity_daily,
      workdays:  this.i18n.periodicity_workdays,
      weekly:    this.i18n.periodicity_weekly,
      biweekly:  this.i18n.periodicity_biweekly,
      monthly:   this.i18n.periodicity_monthly,
      quarterly: this.i18n.periodicity_quarterly,
      yearly:    this.i18n.periodicity_yearly,
    };
  }

  /** Human-readable date/time line. */
  protected readonly dateLabel = computed((): string => {
    const e = this.calevent();
    const i18nKey = getWeekdayI18nKey(e.startDate, true);
    const day = i18nKey.split('.').pop() ?? '';
    const wdMap = this.wdAbbr;
    const wd = (wdMap as Record<string, () => string>)[day]?.() ?? '';
    const startView = storeToView(e.startDate);

    if (e.fullDay) {
      const lastDay = getCaleventLastDay(e);
      const endView = lastDay !== e.startDate ? ` - ${storeToView(lastDay)}` : '';
      return `${wd} ${startView}${endView}`;
    }

    const endTime = addTime(e.startTime, 0, e.durationMinutes);
    const timeRange = e.startTime ? ` ${e.startTime} - ${endTime}` : '';
    return `${wd} ${startView}${timeRange}`;
  });

  /** Translated periodicity label — empty when the event is not part of a series. */
  protected readonly periodicityLabel = computed((): string => {
    const e = this.calevent();
    if (!e.periodicity || e.periodicity === 'once' || e.periodicity === '') return '';
    const periodicityMap = this.periodicity;
    return (periodicityMap as Record<string, () => string>)[e.periodicity]?.() ?? '';
  });

  protected readonly until = computed(() => this.calevent().repeatUntilDate ? ` bis ${storeToView(this.calevent().repeatUntilDate)}` : '');

  public async cancel(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'cancel');
  }

  /** The store opens the call: this modal must not import it. */
  protected async joinOnlineMeeting(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'onlineMeeting');
  }

  protected async openGroupChat(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'groupChat');
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.calevent(), 'confirm');
  }
}
