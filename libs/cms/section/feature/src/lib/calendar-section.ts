import { CUSTOM_ELEMENTS_SCHEMA, Component, ComponentRef, DestroyRef, PLATFORM_ID, ViewContainerRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { IonCard, IonCardContent } from '@ionic/angular';

import type { CalendarOptions, EventInput } from '@fullcalendar/core';

import { CalendarSection, CalendarSmallScreenView, CalEventModel } from '@okr/shared-models';
import { Spinner } from '@okr/shared-ui';
import { DateFormat, debugData, debugMessage, formatPattern, parseDate } from '@okr/shared-util-core';
import { isBrowser } from '@okr/shared-util-angular';

import { convertCalEventToFullCalendar } from '@okr/calendar-calevent-util';
import { CalEventStore } from '@okr/calendar-calevent-feature';

import { CalendarStore } from './calendar-section.store';
import type { CalendarView } from './calendar-view';

@Component({
  selector: 'okr-calendar-section',
  standalone: true,
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important;}
    /* no fixed height: the calendar uses height:'auto' and must size to its content,
       otherwise the last hours of the time grid get clipped on narrow screens. */
    full-calendar { width: 100%; }
    .fc-toolbar-title { font-size: 0.5em; }

    @media (max-width: 600px) {
      :host ::ng-deep .fc-toolbar-title { font-size: 1em; }
    }
  `],
  providers: [CalendarStore, CalEventStore],
  imports: [
    Spinner,
    IonCard, IonCardContent
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if(isLoading()) {
    <okr-spinner />
    } @else {
    <ion-card>
      <!-- <okr-optional-card-header [title]="title()" [subTitle]="subTitle()" /> -->
      <ion-card-content>
        <div [style.display]="'block'">
          {{ filteredEvents().length }} {{ calendarStore.i18n.calevents() }}
          @if (!componentRef()) {
            <okr-spinner />
          }
          <div #calendarHost></div>
        </div>
      </ion-card-content>
    </ion-card>
    }
  `,
})
export class CalendarSectionComponent {
  protected calendarStore = inject(CalendarStore);
  protected calEventStore = inject(CalEventStore);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);

  /** Tracks whether the viewport is narrow (phones), so the calendar can switch to a mobile-friendly agenda/month list. */
  protected readonly isMobile = signal(false);
  /** The user's small-screen preference (profile settings); legacy user docs lack the field → list. */
  private readonly mobileListView = computed(() =>
    (this.calendarStore.currentUser()?.smallScreenCalendarView ?? CalendarSmallScreenView.List) === CalendarSmallScreenView.List);

  // inputs
  public section = input<CalendarSection>();
  public editMode = input<boolean>(false);
  private calendarHost = viewChild('calendarHost', { read: ViewContainerRef });
  /** Guards against a second mount while the chunk is in flight; a signal so the effect re-runs
   *  once the flight ends (the host may have been swapped meanwhile). */
  private readonly creatingCalendar = signal(false);
  protected readonly componentRef = signal<ComponentRef<CalendarView> | undefined>(undefined);

  // derived values
  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  protected readonly calendarName = computed(() => this.section()?.name);
  protected isLoading = computed(() => this.calendarStore.isLoading());
  protected filteredEvents = computed(() => this.calendarStore.calevents());
  protected calendarEvents = computed<EventInput[]>(() => {
    return this.filteredEvents().map(event => ({
      ...convertCalEventToFullCalendar(event),
      extendedProps: { eventKey: event.okey },
      backgroundColor: '#3788d8',
      borderColor: '#3788d8'
    }));
  });

  // The editable subset (initialView, slot times, weekNumbers, editable) comes from
  // the section's saved properties; plugins/toolbar/locale stay as code defaults.
  protected calendarProps = computed<CalendarOptions>(
    () => (this.section()?.properties ?? {}) as CalendarOptions);

  constructor() {
    if (isBrowser(this.platformId)) {
      const mql = window.matchMedia('(max-width: 600px)');
      this.isMobile.set(mql.matches);
      const onChange = (e: MediaQueryListEvent) => this.isMobile.set(e.matches);
      mql.addEventListener('change', onChange);
      this.destroyRef.onDestroy(() => mql.removeEventListener('change', onChange));
    }
    effect(() => {
      const name = this.section()?.name;
      if (name) {
        this.calendarStore.setCalendarName(name);
        this.calEventStore.setCalendarName(name);
      }
      debugMessage(`CalendarSection(): calendarName=${name ?? 'undefined'}`, this.calendarStore.currentUser());
    });
    effect(() => {
      debugData<EventInput[]>('CalendarSection(): events: ', this.filteredEvents(), this.calendarStore.currentUser());
    });
    // Pattern A (lazy-loading skill): the effect body stays synchronous and starts the async work
    // itself. The host lives in the `@else` of `isLoading()`: a reload removes it from the DOM
    // together with the component created in it, so the stale ref must be dropped or the next
    // host is never filled (white calendar after a reload).
    effect(() => {
      const host = this.calendarHost();
      if (!isBrowser(this.platformId)) return;
      const ref = untracked(() => this.componentRef());
      if (!host) {
        if (ref) {
          ref.destroy();
          this.componentRef.set(undefined);
        }
        return;
      }
      if (ref || this.creatingCalendar()) return;
      this.creatingCalendar.set(true);
      void (async () => {
        try {
          const { CalendarView } = await import('./calendar-view');
          // host swapped while the chunk was in flight: a component in a detached container
          // would never be visible, yet its ref would block the remount
          if (untracked(() => this.calendarHost()) !== host) return;
          const created = host.createComponent(CalendarView);
          this.componentRef.set(created);
          created.instance.dateClick.subscribe((e: unknown) => this.onDateClick(e));
          created.instance.eventDrop.subscribe((e: unknown) => this.onEventDrop(e));
          created.instance.eventResize.subscribe((e: unknown) => this.onEventResize(e));
        } finally {
          this.creatingCalendar.set(false);
        }
      })();
    });
    effect(() => {
      const ref = this.componentRef();
      const events = this.calendarEvents();
      const props = this.calendarProps();
      const mobile = this.isMobile();
      const mobileListView = this.mobileListView();
      if (!ref) return;
      ref.setInput('events', events);
      ref.setInput('props', props);
      ref.setInput('isMobile', mobile);
      ref.setInput('mobileListView', mobileListView);
    });
    this.destroyRef.onDestroy(() => this.componentRef()?.destroy());
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async onDateClick(arg: any): Promise<void> {
    if (this.editMode()) return;
    const date = arg.date as Date;
    const startDate = formatPattern(date, DateFormat.StoreDate);
    const startTime = formatPattern(date, 'HH:mm');
    const created = await this.calEventStore.add(false, startDate, startTime);
    // after creating a new event, jump to the weekly view of that event's start date
    if (created) this.gotoWeekOf(created.startDate);
  }

  /** Switch the calendar to the weekly view focused on the given store date (yyyyMMdd). */
  private gotoWeekOf(storeDate: string): void {
    const date = parseDate(storeDate, DateFormat.StoreDate, false);
    if (date) this.componentRef()?.instance.gotoWeek(date);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async onEventDrop(arg: any): Promise<void> {
    console.log('CalendarSection.onEventDrop: ', arg);
    if (this.editMode()) { arg.revert(); return; }
    const eventKey = arg.event.extendedProps?.eventKey as string;
    if (!eventKey) { arg.revert(); return; }
    const calevent = this.filteredEvents().find((e: CalEventModel) => e.okey === eventKey);
    if (!calevent) { arg.revert(); return; }
    const start = arg.event.start as Date;
    const updated: CalEventModel = { ...calevent, startDate: formatPattern(start, DateFormat.StoreDate), startTime: formatPattern(start, 'HH:mm') };
    const saved = await this.calEventStore.edit(updated, false, false, true);
    if (!saved) arg.revert();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async onEventResize(arg: any): Promise<void> {
    if (this.editMode()) { arg.revert(); return; }
    const eventKey = arg.event.extendedProps?.eventKey as string;
    if (!eventKey) { arg.revert(); return; }
    const calevent = this.filteredEvents().find((e: CalEventModel) => e.okey === eventKey);
    if (!calevent) { arg.revert(); return; }
    const start = arg.event.start as Date;
    const end = arg.event.end as Date;
    const durationMinutes = Math.round((end.getTime() - start.getTime()) / 60000);
    const updated: CalEventModel = { ...calevent, startDate: formatPattern(start, DateFormat.StoreDate), startTime: formatPattern(start, 'HH:mm'), endDate: formatPattern(end, DateFormat.StoreDate), durationMinutes };
    const saved = await this.calEventStore.edit(updated, false, false, true);
    if (!saved) arg.revert();
  }
}
