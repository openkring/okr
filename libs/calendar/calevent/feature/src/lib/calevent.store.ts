import { computed, inject, Injector, linkedSignal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Router } from '@angular/router';
import { addMonths } from 'date-fns';
import { deleteField, doc, updateDoc, WriteBatch } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { combineLatest, from, firstValueFrom, map, of } from 'rxjs';

import { FirestoreService, ChatStatusService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { AddressCollection, AddressModel, Attendee, AvatarInfo, CalendarCollection, CalendarModel, CalEventCollection, CalEventModel, CalEventModelName, CategoryListModel, CourseModel, GroupModel, InvitationCollection, InvitationModel, InvitationState, TrainerAgreementModel, WorkEntryModel } from '@okr/shared-models';
import { addDuration, calculateRecurringDates, chipMatches, compareDate, DateFormat, debugListLoaded, extractSecondPartOfOptionalTupel, formatPattern, generateRandomString, getAttendee, getAvatarInfoForCurrentUser, getDayDiff, getArchiveInclusiveQuery, getFullName, getSystemQuery, getTodayStr, fill, isCalendarPublic, isAfterOrEqualDate, nameMatches, pad, prettyFormatDate, shiftCaleventEndDate, publicAppOrigin, removeKeyFromOkrModel, warn, chatBlockedAlertMessage, isChatBlockedError, hasRole, isExternalCalevent } from '@okr/shared-util-core';
import { canOpenGroupChat, groupChatRoomParam } from '@okr/subject-group-util';
import { confirm, copyToClipboardDeferred, error, lazyService, navigateByUrl, notify, okrPrompt, showToast } from '@okr/shared-util-angular';
import { InvitationService } from '@okr/relationship-invitation-data-access';
import { getInvitationIndex, type InviteGuestFormData, type InviteGuestI18n, type InvitePersonsFormData, type InvitePersonsI18n } from '@okr/relationship-invitation-util';
import { MAX_DATES_PER_SERIES } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';

import { MembershipService } from '@okr/relationship-membership-data-access';
import { LocationService } from '@okr/location-data-access';
import { mergeLocationLists, missingLocationKeys } from '@okr/location-util';

import { CalEventService } from '@okr/calendar-calevent-data-access';
import { AliasMintService } from '@okr/system-alias-data-access';
import { SeenService } from '@okr/user-data-access';
import { addInvitedAttendee, applyAttendanceFor, applyInvitationAnswer, canAttendCalevent, isCaleventAttendee, mayJoinOpenCalevent, courseKeyChanged, courseKeysOf, lockedCoursesOf, seriesPlanCourseKeys, toAttendeeState, CALEVENT_I18N_KEYS, EXTERNAL_CALENDAR_I18N_KEYS, resetActivity, resetAttendance, confirmedOccurrences, seenKeyFor, toSeenCounts, unseenActivityFor, findConflictingCalEvents, duplicateEventFindings, groupAttendeesForEmail, ATTENDEE_EMAIL_CATEGORIES, type AttendeeEmailCategory, buildCalEventLink, buildSchedulePollLink, formatSchedulePollInviteMessage, formatScheduleCloseMessage, getCaleventGroupKey, getCaleventIndex, isAttendanceClosed, getSeriesUpdateFields, isCalEvent, newCalEvent, isCaleventInView, isPersonalCalendarName, mergeAttendee, planSeriesReconcile, resolveCalendars, SchedulePollFormData, SchedulePollRow, stampActedBy, type CaleventRange, defaultListRange, mergeMonthSnapshots, monthQuery, monthsToLoad, overlapsRange, pollProposals, isOrganiserOnlyEdit, newOrganiserKeys, organiserChanged, organiserMessageDraft, withOrganiserReminder, ORGANISER_MESSAGE_MAX, getWrittenCountLabel } from '@okr/calendar-calevent-util';
import { RegressionSelectionModal, showCalEventInfo } from '@okr/calendar-calevent-ui';
import { GrantorAttendanceService } from '@okr/relationship-mandate-feature';
import { MANDATE_I18N_KEYS } from '@okr/relationship-mandate-util';
import { createComment } from '@okr/comment-util';
import { openReport } from '@okr/shared-ui';
import { isVideoEnabledIn } from '@okr/video-util';
import { activeFirebaseApp } from '@okr/shared-config';
import { OnlineMeetingLauncher } from './online-meeting.launcher';
import { AttendeeEmailGroup, AttendeeEmailSelectModal } from './attendee-email-select.modal';

/** Spec 1.226: the occurrences (and their dates) a save gave their current organiser — whom a message is about. */
export interface OrganiserTarget { keys: string[]; dates: string[] }

/**
 * Der Alias-Space der Termin-Kurzlinks: ein `redirect`-Space mit `targetTypes: ['url']`
 * und `roleNeeded: 'registered'`. Der Name steht in der URL (/s/link/<code>) und ist deshalb
 * nach dem ersten Alias unveränderlich.
 */
const CALEVENT_ALIAS_SPACE = 'link';

const PUBLIC_CALEVENTS_CF_URL = 'https://europe-west6-bkaiser-org.cloudfunctions.net/getPublicCalEvents';

export type CalEventState = {
  calendarName: string; // all, my, or specific calendar name, tbd: my_pkey (for another user)
  scheduleSeriesId: string;
  /** the dates on screen (1.197): one listener per month of it, plus the month before */
  range: CaleventRange;
  /** load the whole collection instead of the range (only yearly-events: anniversaries across all years) */
  loadAll: boolean;
  /** admin-only: include archived events in the list, to find debris left by a delete-and-recreate */
  showArchived: boolean;

  //filters
  searchTerm: string;
  selectedTag: string;
  selectedCategory: string;
};

export const initialState: CalEventState = {
  calendarName: '',
  scheduleSeriesId: '',
  range: defaultListRange(),
  loadAll: false,
  showArchived: false,

  // filters
  searchTerm: '',
  selectedTag: '',
  selectedCategory: 'all',
};

/**
 * What «Einsatz erfassen» offers at one event (spec 1.167 §7.3): the agreements the caller may record work under there,
 * all his agreements (a stored entry keeps its own), and his entries at the event.
 */
export type RecordWorkContext = {
  agreements: TrainerAgreementModel[];
  allAgreements: TrainerAgreementModel[];
  entries: WorkEntryModel[];
};

export const CalEventStore = signalStore(
  withState(initialState),
  withProps(() => ({
    calEventService: inject(CalEventService),
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    alertController: inject(AlertController),
    chatStatus: inject(ChatStatusService),
    router: inject(Router),
    membershipService: inject(MembershipService),
    locationService: inject(LocationService),
    modelSelectService: inject(ModelSelectService),
    i18nService: inject(I18nService),
    // Lazy: a static import here would drag matrix-js-sdk before the LCP (spec 1.49, F1).
    matrixChatService: lazyService(inject(Injector), () =>
      import('@okr/chat-data-access').then(m => m.MatrixChatService)),
    // Lazy for the same reason (spec 1.132): the course data-access lib and the finance booking service it needs
    // stay out of this chunk's static import graph. Only the lock check of an event that belongs to a course asks.
    courseService: lazyService(inject(Injector), () =>
      import('@okr/calendar-course-data-access').then(m => m.CourseService)),
    // Lazy (spec 1.167 §7.3): «Einsatz erfassen» needs the trainer-billing libs only once an ActionSheet opens, so they
    // stay out of the calendar's static import graph.
    trainerBillingService: lazyService(inject(Injector), () =>
      import('@okr/finance-trainer-billing-data-access').then(m => m.TrainerBillingService)),
    /** the caller's trainer agreements, read once per store on the first ActionSheet (`recordWorkContext`) */
    trainerAgreements: { personKey: '', load: undefined as Promise<TrainerAgreementModel[]> | undefined },
    invitationService: inject(InvitationService),
    aliasMintService: inject(AliasMintService),
    seenService: inject(SeenService),
    // Vollmacht (spec 1.180 §5.2): sign-up for a grantor; shared with the calendar section
    grantorAttendance: inject(GrantorAttendanceService),
    // spec 1.184: small and static; the call modal behind it is a dynamic import
    onlineMeetingLauncher: inject(OnlineMeetingLauncher),
  })),
  withProps((store) => ({
    mandateI18n: store.i18nService.translateAll(MANDATE_I18N_KEYS),
    /** per active `calevent.attend` grantor: what the attendance checks need (see GrantorAttendanceService) */
    grantorContexts: store.grantorAttendance.contexts,
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(CALEVENT_I18N_KEYS),
    /** spec 1.240: subscribe modal, banner of a subscribed calendar, hint on an imported event */
    externalI18n: store.i18nService.translateAll(EXTERNAL_CALENDAR_I18N_KEYS),

    // returns a list of unigue organization keys for the current user
    // ie. all orgs that the current user is a member of
    membershipsForCurrentUserResource: rxResource({
      params: () => ({
        personKey: store.appStore.currentUser()?.personKey
      }),
      stream: ({params}) => {
        const personKey = params.personKey;
        if (!personKey) return of([]);
        return store.membershipService.listOrgsOfMember(personKey, 'person');
      }
    }),

    // all locations of the tenant — used by the location typeahead in the edit modal
    locationsResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => params.currentUser ? store.locationService.list() : of([]),
    }),

    // the user's "seen" markers — with the events' activityCount they make the unseen badge
    seenResource: rxResource({
      params: () => ({ uid: store.appStore.currentUser()?.okey }),
      stream: ({ params }) => store.seenService.list(params.uid),
    }),

    invitationsForCurrentUserResource: rxResource({
      params: () => store.appStore.currentUser()?.personKey,
      stream: ({ params: personKey }) => store.invitationService.listOfInvitees([personKey]),
    }),
  })),

  withComputed((state) => {
    return {
      seenCounts: computed(() => toSeenCounts(state.seenResource.value() ?? [])),
    }
  }),
  
  // returns all calendars that belong to orgs of the current user
  withProps((store) => ({
    calendarsForCurrentUserResource: rxResource({
      params: () => ({
        orgKeys: store.membershipsForCurrentUserResource.value() ?? []
      }),
      stream: ({params}) => {
        const orgKeys: string[] = params.orgKeys;
        if (!orgKeys || orgKeys.length === 0) return of([]);
        // Get all calendars and filter by owner
        return store.appStore.firestoreService.searchData<CalendarModel>(CalendarCollection, getSystemQuery(store.appStore.env.tenantId), 'owner', 'asc').pipe(
          map((calendars: CalendarModel[]) => {
            // Find calendar keys where owner matches any orgKey
            const calendarKeys: string[] = [];
            for (const cal of calendars) {
              if (orgKeys.includes(cal.owner)) {
                calendarKeys.push(cal.okey);
              }
            }
            return calendarKeys;
          })
        );
      }
    })
  })),

  withComputed((state) => {
    return {
      calendarsOfCurrentUser: computed(() => state.calendarsForCurrentUserResource.value() ?? []),
      locations: computed(() => state.locationsResource.value() ?? []),
    }
  }),

  withProps((store) => ({
    /**
     * The occurrences of the open schedule poll, streamed by seriesId (1.197 review): the poll's
     * dates may lie anywhere, so it must never read from the range-bound calEvents().
     */
    scheduleSeriesResource: rxResource({
      params: () => ({ seriesId: store.scheduleSeriesId() }),
      stream: ({ params }) => params.seriesId
        ? store.appStore.firestoreService.searchData<CalEventModel>(CalEventCollection,
          [...getSystemQuery(store.appStore.env.tenantId), { key: 'seriesId', operator: '==', value: params.seriesId }], 'none')
        : of([]),
    }),
    caleventsResource: rxResource({
      params: () => ({
        calendarName: store.calendarName(),
        calendarsOfCurrentUser: store.calendarsForCurrentUserResource.value() ?? [],
        range: store.range(),
        loadAll: store.loadAll(),
        showArchived: store.showArchived(),
        personKey: store.appStore.currentUser()?.personKey ?? '',
        invitedEventKeys: (store.invitationsForCurrentUserResource.value() ?? []).map(inv => inv.caleventKey)
      }),
      stream: ({ params }) => {
        const calName = params.calendarName;
        if (!calName || calName.length === 0) return of([]);
        if (!store.appStore.fbUser()) {
          if (calName !== 'public') return of([]);
          const tenantId = store.appStore.tenantId();
          const url = `${PUBLIC_CALEVENTS_CF_URL}?tenantId=${encodeURIComponent(tenantId)}`;
          // the endpoint returns an allow-list projection (no attendees, attendance, organisers): fill the rest
          // with the model defaults so the list code sees complete events
          return from(fetch(url)
            .then(r => r.ok ? r.json() as Promise<Partial<CalEventModel>[]> : [])
            .then(list => list.map(e => ({ ...new CalEventModel(tenantId), ...e }) as CalEventModel))
            .then(list => params.loadAll ? list : list.filter(e => overlapsRange(e, params.range))));
        }
        // 'Archivierte anzeigen' drops the isArchived filter from the QUERY, not from a
        // client-side predicate: an archived event is never fetched otherwise.
        const query = params.showArchived
          ? getArchiveInclusiveQuery(store.appStore.env.tenantId)
          : getSystemQuery(store.appStore.env.tenantId);
        const fs = store.appStore.firestoreService;
        // 1.197: one listener per month of the range plus the month before it (multi-day events).
        // FirestoreService caches each month query and keeps it 30 s after the last unsubscribe.
        const events$ = params.loadAll
          ? fs.searchData<CalEventModel>(CalEventCollection, query, 'startDate', 'asc')
          : combineLatest(monthsToLoad(params.range).map(month =>
              fs.searchData<CalEventModel>(CalEventCollection, [...query, ...monthQuery(month)], 'startDate', 'asc')))
              .pipe(map(mergeMonthSnapshots));
        return events$.pipe(
          map(events => {
            const seen = new Set<string>();
            const result: CalEventModel[] = [];
            for (const e of events) {
              if (seen.has(e.okey)) continue;
              // Reach: the owning calendar's members — plus anybody holding an invitation to
              // exactly this occurrence. See isCaleventInView for the whole rule.
              if (!isCaleventInView(e, calName, {
                myCalendarKeys: params.calendarsOfCurrentUser,
                personKey: params.personKey,
                isInvited: params.invitedEventKeys.includes(e.okey),
              })) {
                continue;
              }
              // the look-back month brings single-day events before the range: drop them
              if (!params.loadAll && !overlapsRange(e, params.range)) continue;
              seen.add(e.okey);
              result.push(e);
            }
            return result;
          })
        );
      }
    }),
    calendarsResource: rxResource({
      params: () => ({
        currentUser: store.appStore.currentUser()
      }),
      stream: ({params}) => {
        if (!params.currentUser) return of([]);
        return store.firestoreService.searchData<CalendarModel>(CalendarCollection, getSystemQuery(store.appStore.tenantId()), 'name', 'asc').pipe(
          debugListLoaded<CalendarModel>('CalEventStore.calendars', params.currentUser)
        );
      }
    }),
  })),

  withComputed((state) => {
    return {
      // 1.197: a new range drops the resource's value until its months arrive — keep showing the
      // previous events meanwhile, so the list does not blank out and the calendar keeps its events
      calEvents: linkedSignal<{ value: CalEventModel[] | undefined, loading: boolean }, CalEventModel[]>({
        source: () => ({ value: state.caleventsResource.value(), loading: state.caleventsResource.isLoading() }),
        computation: (source, previous) => source.value ?? (source.loading ? previous?.value ?? [] : []),
      }),
      invitations: computed(() => state.invitationsForCurrentUserResource.value() ?? []),

      /**
       * okeys of every calendar owned by a group. Open sign-up on those is members-only
       * (`mayJoinOpenCalevent`) — a poll-born event is open so its group can still answer it, not
       * so the whole tenant can join a group's training.
       */
      groupCalendarKeys: computed(() => (state.calendarsResource.value() ?? [])
        .filter((cal: CalendarModel) => cal.owner?.startsWith('group.') === true)
        .map((cal: CalendarModel) => cal.okey)),

      calendar: computed(() => {
        const calName = state.calendarName();
        if (calName.length === 0 || calName === 'all' || calName === 'my') return undefined;
        return state.calendarsResource.value()?.find((cal: CalendarModel) => cal.okey === calName);
      }),
      isLoading: computed(() => state.caleventsResource.isLoading() || state.calendarsResource.isLoading()),
    }
  }),

  withComputed((state) => {
    return {
      calEventsCount: computed(() => state.calEvents().length),
      currentUser: computed(() => state.appStore.currentUser()),
      tenantId: computed(() => state.appStore.tenantId()),
      isGroupCalendar: computed(() => state.calendar()?.owner?.startsWith('group.') ?? false),
      groupCalendarId: computed(() => {
        const owner = state.calendar()?.owner;
        if (owner && owner.startsWith('group.')) {
          return owner.substring(6);
        }
        return '';
      }),

      /**
       * The group a schedule poll belongs to, read from the POLL rather than from the calendar the
       * user happens to be looking at. `calevent.viewSchedule` opens a poll straight out of the
       * 'all' list, where `groupCalendarId` is empty — deriving the members from the selected
       * calendar would render that poll as an empty, read-only table.
       *
       * Falls back to the selected calendar so a draft (which has no events yet) still resolves.
       */
      scheduleGroupId: computed(() => {
        const toGroupId = (owner: string | undefined): string =>
          owner?.startsWith('group.') === true ? owner.substring(6) : '';
        const seriesId = state.scheduleSeriesId();
        if (!seriesId) return toGroupId(state.calendar()?.owner);
        const proposed = pollProposals(state.scheduleSeriesResource.value() ?? [])[0];
        const calendarKey = proposed?.calendars?.[0];
        return toGroupId(calendarKey
          ? (state.calendarsResource.value() ?? []).find((cal: CalendarModel) => cal.okey === calendarKey)?.owner
          : undefined);
      }),
      filteredCalEvents: computed(() => 
        state.calEvents()?.filter((calEvent: CalEventModel) =>
          // text columns of a schedule poll are dated today only to be storable — never show them
          !calEvent.columnLabel &&
          nameMatches(calEvent.index, state.searchTerm()) &&
          nameMatches(calEvent.type, state.selectedCategory()) &&
          chipMatches(calEvent.tags, state.selectedTag()))
      )
    };
  }),

  withProps((store) => ({
    // members of the group owning the currently selected calendar; empty in the 'all'/'my' views
    groupMembersResource: rxResource({
      params: () => ({ groupId: store.groupCalendarId() }),
      stream: ({ params }) => params.groupId
        ? store.membershipService.listMembersOfOrg(params.groupId, 'group')
        : of([]),
    }),

    // members of the group owning the OPEN POLL — the rows of the poll table. Keyed on
    // scheduleGroupId, so it resolves no matter which calendar the poll was opened from.
    scheduleMembersResource: rxResource({
      params: () => ({ groupId: store.scheduleGroupId() }),
      stream: ({ params }) => params.groupId
        ? store.membershipService.listMembersOfOrg(params.groupId, 'group')
        : of([]),
    }),
  })),

  withComputed((state) => ({
    groupMembers: computed(() => state.groupMembersResource.value() ?? []),
    scheduleMembers: computed(() => state.scheduleMembersResource.value() ?? []),
  })),

  withMethods((store) => {
    return {
      reset() {
        patchState(store, initialState);
      },

      reload() {
        store.caleventsResource.reload();
        store.calendarsResource.reload();
        store.invitationsForCurrentUserResource.reload();
        // No firestoreService.clearCache() here: searchData hands back a LIVE collectionData
        // listener, so a write propagates on its own in the next snapshot — there is nothing
        // stale to evict. Evicting mid-flight only opened a second listener alongside the one
        // the current subscribers still hold.
      },

      /******************************** setters (filter) ******************************************* */
      setCalendarName(calendarName: string) {
        const calendarNames = calendarName.split(',');
        if (calendarNames.length !== 1) {
          warn(`CalEventStore.setCalendarName: exactly one calendar name expected (${calendarNames.join(', ')}).`);
          return;
        }
        patchState(store, { calendarName });
      },
      
      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedCategory(selectedCategory: string) {
        patchState(store, { selectedCategory });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      /** the dates on screen (1.197); the store loads the months of this range */
      setRange(range: CaleventRange): void {
        const current = store.range();
        if (current.from === range.from && current.to === range.to) return;
        patchState(store, { range });
      },

      /** load the whole collection (yearly-events) instead of the range */
      setLoadAll(loadAll: boolean): void {
        patchState(store, { loadAll });
      },

      /**
       * Admin-only view switch: include archived events. Archived events are this app's deleted
       * events, so they are debris — the toggle exists to FIND that debris (an abandoned series,
       * a duplicate somebody gave up on), not to work with it.
       */
      toggleShowArchived(): void {
        patchState(store, { showArchived: !store.showArchived() });
      },

      setScheduleSeriesId(seriesId: string): void {
        patchState(store, { scheduleSeriesId: seriesId });
      },

      /******************************** getters ******************************************* */

      /** Returns true if any of the calEvent's calendars is owned by a group. */
      isGroupCalevent(calEvent: CalEventModel): boolean {
        const calendars = store.calendarsResource.value() ?? [];
        return (calEvent.calendars ?? []).some(calKey =>
          calendars.find(c => c.okey === calKey)?.owner?.startsWith('group.') === true
        );
      },

      getTags(): string {
        return store.appStore.getTags('calevent');
      },

      getTypes(): CategoryListModel {
        return store.appStore.getCategory('calevent_type');
      },

      getPeriodicities(): CategoryListModel {
        return store.appStore.getCategory('periodicity');
      },

      getLocale(): string {
        return store.appStore.appConfig().locale;
      },

      /******************************* course lock (spec 1.132) *************************************** */
      /**
       * True — after telling the user why — when one of the courses is LOCKED. The rules deny archiving or deleting an
       * event of a locked course and creating one with its key; checked BEFORE the first write, because a denial
       * after a committed batch leaves a half-written series. The courses are read fresh by key; a lookup that fails
       * does not block anything, the rules stay the backstop.
       * @param kind 'remove' = events would be archived/deleted, 'add' = events would be created,
       *        'cancel' = an event would be cancelled or reinstated (the rules treat that like archiving)
       */
      async refuseLockedCourse(courseKeys: string[], kind: 'remove' | 'add' | 'cancel'): Promise<boolean> {
        if (courseKeys.length === 0) return false;
        try {
          const service = await store.courseService();
          const courses: (CourseModel | undefined)[] = await Promise.all(courseKeys.map(key => firstValueFrom(service.read(key))));
          if (lockedCoursesOf(courses).length === 0) return false;
        } catch (ex) {
          warn(`CalEventStore.refuseLockedCourse: course lookup failed, the rules decide: ${ex}`);
          return false;
        }
        const message = kind === 'remove' ? store.i18n.courses_locked_remove()
          : kind === 'cancel' ? store.i18n.courses_locked_cancel() : store.i18n.courses_locked_add();
        await confirm(store.alertController, message, store.i18n.ok(), '');
        return true;
      },

      /** Removal of these events (see `refuseLockedCourse`). */
      refuseLockedCourseRemoval(events: CalEventModel[]): Promise<boolean> {
        return this.refuseLockedCourse(courseKeysOf(events), 'remove');
      },

      /******************************* CRUD on single event  *************************************** */
      /** `patch` prefills fields the caller already knows — a drag-selected duration or a
       *  multi-day full-day span. Applied after the defaults, so it always wins. A course's «Serie hinzufügen»
       *  (spec 1.132 §6) presets `courseKey` (and the course's period) here; the event then belongs to the course
       *  from its first save, which is what lets a trainer create it (the rules ask for a course editor). */
      async add(readOnly = true, startDate?: string, startTime?: string, skipReload = false, patch?: Partial<CalEventModel>): Promise<CalEventModel | undefined> {
        const cal = store.calendarName();
        const personal = isPersonalCalendarName(cal);
        // 'Termin erfassen' is offered to every registered user, because on a personal calendar
        // (or as a group admin) they may create one. On a shared calendar they may not — explain
        // why and where they can, instead of the silent no-op this used to be.
        if (readOnly && !personal) {
          await confirm(store.alertController, store.i18n.create_no_permission(), store.i18n.ok(), '');
          return undefined;
        }
        const newCalevent = newCalEvent(store.tenantId(), store.appStore.getCategory('calevent_type'));
        newCalevent.startDate = startDate ?? getTodayStr();
        newCalevent.startTime = startTime ?? '09:00';
        // the creator is always the initial organiser (plain registered users cannot change it, see calevent.form)
        const user = store.currentUser();
        const avatar = user ? getAvatarInfoForCurrentUser(user) : undefined;
        newCalevent.responsiblePersons = avatar ? [avatar] : [];
        if (personal) {
          // personal event: no calendar, organiser cannot be changed
          newCalevent.calendars = [];
        } else {
          newCalevent.calendars = resolveCalendars(cal, store.tenantId());
        }
        const untilDate = addMonths(new Date(), 3);
        newCalevent.repeatUntilDate = formatPattern(untilDate, DateFormat.StoreDate);
        Object.assign(newCalevent, patch ?? {});
        return await this.edit(newCalevent, true, false, false, skipReload);
      },

      /** Guard only — CalEventList opens the modal so it can pass its own injector. */
      schedule(): boolean {
        if (!store.isGroupCalendar()) {
          error(store.toastController, CALEVENT_I18N_KEYS.schedule_group_only);
          return false;
        }
        return true;
      },

      /**
       * Best-effort post into the group's Matrix room. The chat client may not be initialised if
       * the user never opened chat this session, so a failure only warns — it must never block a
       * poll from being created or closed.
       */
      async notifyGroupRoom(message: string): Promise<void> {
        const groupId = store.groupCalendarId();
        if (!groupId) return;
        // 1.107: a side effect of the poll — while the chat is blocked it is skipped silently
        if (this.isChatBlocked()) return;
        try {
          const functions = getFunctions(activeFirebaseApp(), 'europe-west6');
          const fn = httpsCallable<{ groupId: string; op: string }, { roomId: string }>(functions, 'matrixUser');
          const { data } = await fn({ groupId, op: 'requestGroupRoomAccess' });
          const matrix = await store.matrixChatService();
          await matrix.ensureInitialized();
          await matrix.sendMessage(data.roomId, message);
        } catch (err) {
          if (isChatBlockedError(err, this.isChatBlocked())) return;
          warn(`CalEventStore.notifyGroupRoom: ${err}`);
          await showToast(store.toastController, store.i18n.schedule_no_room());
        }
      },

      /** 1.107: true while the chat is blocked for the current person (read live, not captured). */
      isChatBlocked(): boolean {
        return store.chatStatus.isEffectivelyBlocked(store.currentUser()?.personKey);
      },

      /** 1.107: the admin's maintenance message (or the default) instead of an error toast. */
      async showChatBlockedNotice(): Promise<void> {
        await notify(
          store.alertController,
          store.i18n.chat_blocked_title(),
          chatBlockedAlertMessage(store.chatStatus.message(), store.i18n.chat_blocked_default()),
          store.i18n.ok(),
        );
      },

      /**
       * Writes the whole poll in one go — and writes NOTHING to `invitations`.
       *
       * A poll used to mint one invitation per (member × column). That flooded every member's
       * dashboard widget with `members × columns` pending rows for what is only a preference, and
       * the widget could not tell a proposal apart from a real appointment. The answers now live in
       * each proposed calevent's `attendees`, which is where the series-attendance table already
       * read them from for open events.
       *
       * The proposals are created OPEN for the same reason: once the poll closes, a member who
       * never answered must still be able to answer on the winning date, and a closed event without
       * an invitation can never be answered (`canAttendCalevent`). Open on a group calendar means
       * open to that group — see `mayJoinOpenCalevent`.
       */
      async createSchedulePoll(data: SchedulePollFormData): Promise<void> {
        const currentUser = store.currentUser();
        const groupId = store.groupCalendarId();
        // throw, don't return: the caller dismisses on success, so a silent no-op would look saved
        if (!currentUser || !groupId) throw new Error('CalEventStore.createSchedulePoll: no current user or no group calendar');

        const seriesId = generateRandomString(18);
        const pollTypes = store.appStore.getCategory('calevent_type');
        const myResponses = data.rows[0]?.responses ?? {};
        const myComment = data.rows[0]?.comment ?? '';
        const myAvatar = getAvatarInfoForCurrentUser(currentUser);

        await store.firestoreService.commitBatch('createSchedulePoll', (batch) => {
          let eventIndex = 0;
          for (const column of data.columns) {
            const calevent = newCalEvent(store.tenantId(), pollTypes);
            calevent.okey = seriesId + pad(eventIndex, 2);
            calevent.seriesId = seriesId;
            calevent.name = data.name;
            calevent.description = data.description;
            calevent.state = 'proposed';
            calevent.startDate = column.startDate;
            calevent.startTime = column.startTime;
            calevent.columnLabel = column.columnLabel ?? '';
            // frozen at creation: it decides how the poll is closed, and afterwards marks the
            // winners as a poll-born (rule-less) series
            calevent.pollMultiSelect = data.multiSelect;
            calevent.fullDay = column.startTime.length === 0;
            calevent.durationMinutes = calevent.fullDay ? 1440 : 120;
            calevent.calendars = [store.calendarName()];
            calevent.responsiblePersons = [{
              key: currentUser.personKey, name1: currentUser.firstName, name2: currentUser.lastName,
              modelType: 'person', type: '', subType: '', label: '',
            }];
            calevent.index = getCaleventIndex(calevent);
            // the author's own draft answers — the only ones that exist at creation time. No
            // transaction needed: the document is brand new and nobody else can be writing it yet.
            calevent.attendees = myAvatar
              ? mergeAttendee([], myAvatar, myResponses[column.id] ?? 'pending', myComment)
              : [];
            const eventRef = doc(store.firestoreService.firestore, `${CalEventCollection}/${calevent.okey}`);
            batch.set(eventRef, removeKeyFromOkrModel(structuredClone(calevent)));
            eventIndex++;
          }
        });

        await this.publishSchedulePoll(data.name, seriesId);
      },

      /**
       * Offers to announce the finished poll in the group chat. Asking rather than sending is the
       * point: the poll exists either way, and the author may well want to word the call to action
       * themselves — the message is the only thing that makes members open the link at all.
       *
       * The link is a short alias over `buildSchedulePollLink`, minted with `resolveAlias` and not
       * `createAlias`: the alias is the poll's IDENTITY, so re-announcing the same poll reuses the
       * same code instead of minting a second one. A tenant without a seeded `link` space simply
       * gets the long URL — a missing short link must never cost the announcement.
       *
       * Both links point at the tenant's public app origin, never the page's own: from a dev
       * server the target would be `http://localhost:4200`, which `resolveAlias` rejects and which
       * nobody reading the group chat could open anyway.
       */
      async publishSchedulePoll(name: string, seriesId: string): Promise<void> {
        const origin = publicAppOrigin(store.appStore.appConfig().appDomain, store.appStore.tenantId());
        const longLink = buildSchedulePollLink(origin, store.calendarName(), seriesId);
        const result = await store.aliasMintService.resolveAlias({
          space: CALEVENT_ALIAS_SPACE,
          original: `schedulePoll.${seriesId}`,
          targetType: 'url',
          targetUrl: longLink,
          notes: name,
        });
        if (!result.ok) warn(`CalEventStore.publishSchedulePoll -> ${result.code}: ${result.message}`);
        const link = result.ok ? result.url : longLink;

        const message = await okrPrompt(store.alertController, store.i18n.schedule_publish_title(),
          store.i18n.schedule_publish_hint(), store.i18n.schedule_publish_send(), store.i18n.cancel(),
          formatSchedulePollInviteMessage(name, link));
        if (!message) return;   // 'Abbrechen' — the poll stays created, it is just not announced
        await this.notifyGroupRoom(message);
      },

      /**
       * Writes the current user's row into the proposed events' `attendees`.
       *
       * A transaction, not a batch, and the difference matters here: `attendees` is ONE array field
       * shared by every member of the group. A batch writes the array the client last saw, so two
       * people answering a chat-blasted poll within the same second would silently erase each
       * other's answer. The transaction re-reads each document and replays `mergeAttendee`, which
       * only ever touches the current user's own entry.
       *
       * `proposedEvents` comes from the caller (the modal already has the sorted column list) so the
       * transaction reads exactly the documents it writes.
       */
      async saveSchedulePollResponses(proposedEvents: CalEventModel[], rows: SchedulePollRow[]): Promise<void> {
        const currentUser = store.currentUser();
        // by personKey, not rows[0]: the current user is only sorted first when they have a row at all
        const myRow = currentUser ? rows.find(row => row.key === currentUser.personKey) : undefined;
        const avatar = currentUser ? getAvatarInfoForCurrentUser(currentUser) : undefined;
        if (!myRow || !currentUser || !avatar || proposedEvents.length === 0) return;
        const comment = myRow.comment ?? '';

        await store.firestoreService.runTransactionWithRetry('saveSchedulePollResponses', async (transaction) => {
          const refs = proposedEvents.map(event =>
            doc(store.firestoreService.firestore, `${CalEventCollection}/${event.okey}`));
          // every read must happen before the first write — a Firestore transaction rule, not a style choice
          const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
          snapshots.forEach((snapshot, index) => {
            if (!snapshot.exists()) return;   // the organiser deleted the column while we were answering
            const attendees = (snapshot.data() as CalEventModel).attendees ?? [];
            const newState = myRow.responses[proposedEvents[index].okey] ?? 'pending';
            transaction.update(refs[index], { attendees: mergeAttendee(attendees, avatar, newState, comment) });
          });
        });
        await showToast(store.toastController, store.i18n.schedule_response_saved());
      },

      /******************************* series attendance *************************************** */
      /**
       * Every live invitation pointing at one of the given occurrences — the closed half of a
       * series attendance table. `store.invitations()` holds only the current user's, which is not
       * enough to render the other members' rows.
       */
      async loadInvitationsFor(eventKeys: string[]): Promise<InvitationModel[]> {
        return store.invitationService.readOfCalevents(eventKeys);
      },

      /**
       * Writes the current user's answers for a whole series in one batch. Each occurrence decides
       * where its answer lives: an open event keeps it in its own `attendees` array, a closed one in
       * the invitation. Cells that did not change (and occurrences the user may not answer) are
       * skipped, so a single tap does not rewrite the whole series.
       *
       * `seriesEvents` is what the caller loaded by seriesId — never calEvents(), which is narrowed
       * by calendar, maxEvents and the past/upcoming filters.
       */
      async saveSeriesAttendance(seriesEvents: CalEventModel[], seriesInvitations: InvitationModel[], row: SchedulePollRow): Promise<void> {
        const currentUser = store.currentUser();
        const personKey = currentUser?.personKey ?? '';
        if (!currentUser || !personKey || row.key !== personKey) return;
        const today = getTodayStr(DateFormat.StoreDateTime);
        // an event write carries the answer (applied to the stored list in the transaction), an invitation write its fields
        const writes: { path: string; fields?: Record<string, unknown>; answer?: InvitationState }[] = [];
        let changed = 0;

        for (const calevent of seriesEvents) {
          const newState = row.responses[calevent.okey];
          if (!newState || newState === 'pending') continue;
          // eine Antwortquelle: der Eintrag in attendees. Haelt der Benutzer zusaetzlich eine
          // Einladung, wird ihr Zustand mitgestempelt — sie traegt die Antwortspur, nicht die Antwort.
          const avatar = getAvatarInfoForCurrentUser(currentUser);
          if (!avatar) continue;
          const current = getAttendee(calevent, personKey)?.state;
          const desired = toAttendeeState(newState);
          const invitation = seriesInvitations.find(
            inv => inv.caleventKey === calevent.okey && inv.inviteeKey === personKey);
          const invitationStale = !!invitation && invitation.state !== newState && !invitation.isLocked;
          if (current === desired && !invitationStale) continue;

          if (current !== desired) {
            // only the attendees field: a full model spread would carry okey into the document.
            // A self answer drops a stamp an earlier answer under a Vollmacht left (R9).
            writes.push({ path: `${CalEventCollection}/${calevent.okey}`, answer: newState });
          }
          if (invitationStale) {
            writes.push({ path: `${InvitationCollection}/${invitation.okey}`,
              fields: invitation.actedByKey
                ? { state: newState, respondedAt: today, actedByKey: deleteField() }
                : { state: newState, respondedAt: today } });
          }
          changed++;
        }
        if (changed === 0) return;
        // a transaction: each occurrence's answer is applied to its STORED attendee list (re-read here), not to the
        // loaded copy, which may be days old and would erase every answer given since (2026-12-17)
        const avatar = getAvatarInfoForCurrentUser(currentUser);
        await store.firestoreService.runTransactionWithRetry('saveSeriesResponses', async (transaction) => {
          const eventWrites = writes.filter(write => write.answer);
          const refs = eventWrites.map(write => doc(store.firestoreService.firestore, write.path));
          const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));   // every read before the first write
          snapshots.forEach((snapshot, index) => {
            const answer = eventWrites[index].answer;
            if (!snapshot.exists() || !answer || !avatar) return;
            const stored = (snapshot.data() as CalEventModel).attendees;
            transaction.update(refs[index], { attendees: stampActedBy(applyInvitationAnswer(stored, avatar, answer), personKey, personKey) });
          });
          for (const { path, fields } of writes) if (fields) transaction.update(doc(store.firestoreService.firestore, path), fields);
        });
        // Who answered what, for a whole series, in one batch — the write that decides whether two
        // members end up on the same occurrence. It had no audit entry at all until now.
        store.calEventService.logSeriesActivity('series-attendance',
          `${seriesEvents[0]?.seriesId ?? ''}: ${seriesEvents[0]?.name ?? ''}, ${changed} Antworten von ${row.firstName} ${row.lastName}`,
          currentUser);
        await showToast(store.toastController, store.i18n.schedule_response_saved());
      },

      /**
       * The winners become definitive and keep their `attendees` — the poll answers ARE the
       * attendee list, so nothing has to be copied anywhere. They stay answerable, which is what
       * lets a member who ignored the poll still answer afterwards: a closed event can only be
       * answered by someone holding an invitation, and a poll no longer mints any.
       *
       * The losing proposals never were real appointments and are simply deleted. Legacy polls
       * (created when answers still lived in `invitations`) additionally have their invitations
       * cleaned up: the losers' entirely, the winners' only where nobody ever answered — an
       * unanswered invitation on an open event is dashboard noise, and the member can now answer
       * the event directly.
       *
       * Two shapes, decided by the mode the poll was created in:
       * - 'Ein Termin suchen' (one winner): the winner is DEcoupled — `seriesId: ''` — and stands
       *   alone, exactly as in v1.
       * - 'Mehrere Termine festlegen': every winner KEEPS the poll's `seriesId`, so the confirmed
       *   dates stay one series (their okeys are already `seriesId + index`). `periodicity` stays
       *   'once': the dates are irregular and no rule describes them, which is why
       *   `pollMultiSelect` stays true — it locks the periodicity against planSeriesReconcile.
       */
      async closeSchedule(selectedEvents: CalEventModel[], authorMessage?: string): Promise<void> {
        if (selectedEvents.length === 0) return;
        const seriesId = selectedEvents[0].seriesId;
        const keepSeries = selectedEvents.length > 1;
        const winnerKeys = selectedEvents.map(e => e.okey);

        // NOT calEvents(): that list is narrowed by calendar/maxEvents/showPastEvents, so a proposal
        // older than ~30 days would survive as an orphan pointing at a series that no longer exists.
        const series = await this.loadSeriesEvents(seriesId);
        const losers = series.filter(
          e => !winnerKeys.includes(e.okey) && e.state === 'proposed');
        const loserKeys = losers.map(e => e.okey);
        // Legacy only — a poll created under the current model has no invitations at all. One batch,
        // capped at Firestore's 500 writes; chunk into 400-write commits if a poll ever grows past it.
        const invitations = await store.invitationService.readOfCalevents([...loserKeys, ...winnerKeys]);
        const obsolete = invitations.filter(inv =>
          loserKeys.includes(inv.caleventKey) ||
          (winnerKeys.includes(inv.caleventKey) && inv.state === 'pending'));
        await store.firestoreService.commitBatch('closeSchedule', (batch) => {
          for (const winner of selectedEvents) {
            batch.update(doc(store.firestoreService.firestore, `${CalEventCollection}/${winner.okey}`),
              keepSeries
                ? { state: 'definitive', periodicity: 'once' }
                : { state: 'definitive', seriesId: '', pollMultiSelect: false });
          }
          for (const loser of losers) {
            batch.delete(doc(store.firestoreService.firestore, `${CalEventCollection}/${loser.okey}`));
          }
          for (const inv of obsolete) {
            batch.delete(doc(store.firestoreService.firestore, `${InvitationCollection}/${inv.okey}`));
          }
        });
        store.calEventService.logSeriesActivity('poll-close',
          `${seriesId}: ${selectedEvents[0].name}, ${selectedEvents.length} bestaetigt (${selectedEvents.map(e => e.startDate).join(', ')}), ${losers.length} verworfen`,
          store.currentUser());

        await this.notifyGroupRoom(formatScheduleCloseMessage(
          selectedEvents[0].name, selectedEvents.map(e => e.startDate), authorMessage));
      },

      async edit(calevent: CalEventModel, isNew: boolean, readOnly = true, initialDirty = false, skipReload = false): Promise<CalEventModel | undefined> {
        if (!isNew) this.markSeen(calevent);
        const { CalEventEditModal } = await import('./calevent-edit.modal');
        // the list leaves shared places out (1.229 §9): read the event's referenced locations by key
        const listed = store.locations();
        const referenced = await firstValueFrom(store.locationService.readMany(missingLocationKeys(
          listed, (calevent.locations ?? []).filter(a => a.modelType === 'location').map(a => a.key)))).catch(() => []);
        const modal = await store.modalController.create({
          component: CalEventEditModal,
          componentProps: {
            calevent,
            currentUser: store.currentUser(),
            types: this.getTypes(),
            periodicities: this.getPeriodicities(),
            tagModel: 'calevent',
            tenantId: store.tenantId(),
            locale: this.getLocale(),
            locations: mergeLocationLists([listed, referenced], 'none', 'asc'),
            readOnly,
            initialDirty
          }
        });
        modal.present();
        const { data, role } = await modal.onDidDismiss();
        if (role === 'confirm' && data && !readOnly) {
          if (isCalEvent(data, store.tenantId())) {
            if (isNew && !await this.confirmNoDuplicate(data)) return undefined;
            // spec 1.226: the reminder date follows every save; the sent marker re-arms on a relevant change
            const before = isNew ? undefined : calevent;
            Object.assign(data, withOrganiserReminder(data, before, store.currentUser()?.personKey));
            let target: OrganiserTarget = { keys: [], dates: [] };
            // an edit of only the organiser fields stays on this occurrence: no scope question, no decoupling (spec 1.226)
            const organiserOnly = !isNew && !!data.seriesId && isOrganiserOnlyEdit(calevent, data);
            if (data.periodicity === 'once' || organiserOnly) {
              // `await isNew ? a : b` awaits the boolean, not the write — reload() then raced the save
              const key = await (isNew
                ? store.calEventService.create(data, store.currentUser())
                : store.calEventService.update(data, store.currentUser()).then(() => data.okey));
              if (key) target = { keys: [key], dates: [data.startDate] };
            } else { // recurring event
              // Backstop for the periodicity lock on a poll-born series (the form renders the field
              // read-only, the Vest suite refuses the save). Its dates are irregular, so
              // planSeriesReconcile would re-expand from this one startDate and archive every
              // sibling date as surplus. Refuse rather than silently destroy the other dates.
              if (data.pollMultiSelect) {
                error(store.toastController, store.i18n.poll_series_helper());
                return undefined;
              }
              if (isNew) {
                target = await this.createNewEventSeries(data);
              } else if (!data.seriesId) { // a single event turned into a series
                target = await this.convertEventToSeries(data);
              } else {  // editing existing series
                const regressionType = await this.askForRegressionType();
                if (!regressionType) return undefined;
                if (regressionType === 'current') {
                  await this.decoupleEventFromSeries(data);
                  target = { keys: [data.okey], dates: [data.startDate] };
                } else { // future or all
                  target = await this.updateEventSeries(data, regressionType);
                }
              }
            }
            if (!skipReload) this.reload();
            await this.offerOrganiserMessage(before, data, target);
            return data;
          }
        }
        return undefined;
      },

      /**
       * Öffnet den Termin mit diesem okey — der Einstieg des `?event=`-Deep-Links.
       *
       * Liest direkt aus Firestore statt aus der geladenen Liste: der Empfänger eines Kurzlinks
       * hat den Kalender des Termins in der Regel nicht gefiltert, und ein Termin ausserhalb des
       * geladenen Zeitfensters würde sonst einfach nichts öffnen.
       */
      async viewByKey(okey: string): Promise<void> {
        const calevent = await firstValueFrom(store.calEventService.read(okey));
        if (!calevent) {
          showToast(store.toastController, store.i18n.copy_link_error());
          return;
        }
        await this.view(calevent);
      },

      /**
       * Kopiert einen kurzen, stabilen Link auf den Termin in die Zwischenablage.
       *
       * Über `resolveAlias` und nicht `createAlias`: der Alias ist die IDENTITÄT des Termins,
       * kein Messpunkt. Der Reverse-Lookup läuft über `original: 'calevent.<okey>'` — der erste
       * Aufruf prägt, jeder weitere bekommt denselben Code zurück. Deshalb wächst die
       * Alias-Liste mit der Zahl der Termine und nicht mit der Zahl der Klicks, und deshalb
       * darf die Aktion allen registrierten Nutzern offenstehen.
       *
       * Ziel ist immer die öffentliche App-Adresse des Mandanten (`publicAppOrigin`), nicht die
       * Adresse der Seite: der Alias wird einmal geprägt und bleibt — ein Link vom Dev-Server
       * (`http://localhost:4200`) wäre für alle anderen tot, und `resolveAlias` lehnt jedes
       * Nicht-https-Ziel ohnehin mit `invalid-argument` ab.
       */
      async copyLink(calevent: CalEventModel): Promise<void> {
        const origin = publicAppOrigin(store.appStore.appConfig().appDomain, store.appStore.tenantId());
        // Kein `await` vor dem Clipboard-Aufruf: das Prägen dauert auf einer kalten Function
        // mehrere Sekunden, danach ist die Nutzergeste verbraucht und Chrome bräuchte eine
        // Berechtigung, die es ohne Geste nicht abfragen kann — der Kopiervorgang blieb dann
        // stumm hängen (7.24/7.25). copyToClipboardDeferred übergibt das Promise dem Browser.
        const url = store.aliasMintService.resolveAlias({
          space: CALEVENT_ALIAS_SPACE,
          original: `${CalEventModelName}.${calevent.okey}`,
          targetType: 'url',
          targetUrl: buildCalEventLink(origin, calevent.okey),
          notes: calevent.name,
        }).then(result => {
          if (result.ok) return result.url;
          // Dem Nutzer der übersetzte Satz, der Konsole die Servermeldung: sie ist genauer (sie
          // steht neben der Regel, die sie ausgelöst hat), aber englisch und für Admins gedacht.
          warn(`CalEventStore.copyLink -> ${result.code}: ${result.message}`);
          throw new Error(result.code);
        });
        try {
          await copyToClipboardDeferred(url);
        } catch (ex) {
          warn(`CalEventStore.copyLink -> clipboard: ${ex}`);
          error(store.toastController, store.i18n.copy_link_error());
          return;
        }
        await showToast(store.toastController, store.i18n.copy_link_conf());
      },

      /**
       * «Email Adressen kopieren»: asks whose addresses (AttendeeEmailSelectModal — participants,
       * waiting list, undecided, declined, each down to single people) and copies their main email
       * right there with «Kopieren (n)». The emails are looked up before the picker opens, because the
       * clipboard write must happen inside the click. The source is the address directory; a person
       * whose email is hidden there (a guest invited by email, `usageEmail: Protected`) is read from the
       * address vault instead — only privileged users may read it, so everybody else gets the directory
       * emails only. The caller gates who sees the action.
       */
      async copyAttendeeEmails(calevent: CalEventModel): Promise<void> {
        const grouped = groupAttendeesForEmail(calevent);
        const labels: Record<AttendeeEmailCategory, string> = {
          confirmed: store.i18n.copy_emails_confirmed(), waiting: store.i18n.copy_emails_waiting(),
          invited: store.i18n.copy_emails_invited(), declined: store.i18n.copy_emails_declined(),
        };
        const groups: AttendeeEmailGroup[] = ATTENDEE_EMAIL_CATEGORIES
          .map(key => ({ key, label: labels[key], persons: grouped[key] }))
          .filter(g => g.persons.length > 0);
        if (groups.length === 0) {
          await showToast(store.toastController, store.i18n.copy_emails_none());
          return;
        }
        const emails: Record<string, string> = {};
        await store.appStore.loadDirectory(groups.flatMap(g => g.persons.map(p => `person.${p.key}`)));
        for (const person of groups.flatMap(g => g.persons)) {
          const email = store.appStore.getDirectoryEntry(`person.${person.key}`)?.favEmail;
          if (email) emails[person.key] = email;
        }
        const missing = [...new Set(groups.flatMap(g => g.persons.map(p => p.key)))].filter(key => !emails[key]);
        if (missing.length > 0 && hasRole('privileged', store.currentUser())) {
          try {
            // 15 keys × 2 tenant values stay within Firestore's 30 disjunctions per query
            for (let i = 0; i < missing.length; i += 15) {
              const query = getSystemQuery(store.tenantId());
              query.push({ key: 'addressChannel', operator: '==', value: 'email' });
              query.push({ key: 'parentKey', operator: 'in', value: missing.slice(i, i + 15).map(key => `person.${key}`) });
              const rows = await store.firestoreService.getDataOnce<AddressModel>(AddressCollection, query, 'none');
              // the favourite row wins; otherwise the first email row of the person
              for (const row of [...rows].sort((a, b) => Number(!!b.isFavorite) - Number(!!a.isFavorite))) {
                const key = row.parentKey?.replace(/^person\./, '');
                if (key && row.email && !emails[key]) emails[key] = row.email;
              }
            }
          } catch (ex) {
            warn(`CalEventStore.copyAttendeeEmails -> vault: ${ex}`);
          }
        }
        const picker = await store.modalController.create({
          component: AttendeeEmailSelectModal,
          componentProps: {
            groups,
            emails,
            i18n: {
              title: store.i18n.copy_emails_title(), intro: store.i18n.copy_emails_intro(),
              copy: store.i18n.copy_emails_copy(), conf: store.i18n.copy_emails_conf(),
              noEmail: store.i18n.copy_emails_no_email(), cancel: store.i18n.cancel(),
            },
          },
        });
        await picker.present();
      },

      /** Comments/documents on the event the user has not looked at yet — the list badge. */
      unseen(calevent: CalEventModel): number {
        return unseenActivityFor(calevent, store.seenCounts(), store.appStore.currentUser()?.personKey ?? '');
      },

      /**
       * Both modals mount the comment and document cards, so opening either IS looking at the
       * activity. Fire-and-forget: the marker is a convenience, never a reason to block a modal.
       */
      markSeen(calevent: CalEventModel): void {
        if (!calevent.okey) return;   // a new, unsaved event has nothing to have seen
        store.seenService.markSeen(store.appStore.currentUser()?.okey, seenKeyFor(calevent.okey), calevent.activityCount ?? 0)
          .catch((ex: unknown) => warn(`CalEventStore.markSeen -> ${ex}`));
      },

      async view(calevent: CalEventModel): Promise<void> {
        this.markSeen(calevent);
        const { CalEventViewModal } = await import('./calevent-view.modal');
        const personKey = store.appStore.currentUser()?.personKey;
        const modal = await store.modalController.create({
          component: CalEventViewModal,
          componentProps: {
            calevent,
            periodicities: this.getPeriodicities(),
            locale: this.getLocale(),
            showGroupChat: !!this.chatGroupOf(calevent),
            // spec 1.240: «Aus externem Kalender <Name>» on an imported event
            externalCalendarName: isExternalCalevent(calevent)
              ? (store.calendarsResource.value() ?? []).find(cal => calevent.calendars.includes(cal.okey))?.name ?? ''
              : '',
            canAnswer: canAttendCalevent(
              calevent,
              store.invitations().some(inv => inv.caleventKey === calevent.okey),
              mayJoinOpenCalevent(calevent.calendars, store.groupCalendarKeys(), store.calendarsOfCurrentUser()),
              isCaleventAttendee(calevent, personKey),
            ),
          }
        });
        modal.present();
        // not awaited: a caller of view() goes on while the modal is open
        modal.onDidDismiss().then(({ role }) => {
          if (role === 'groupChat') return this.openGroupChat(calevent);
          if (role === 'onlineMeeting') return this.joinOnlineMeeting(calevent.okey);
          return undefined;
        });
      },

      /** spec 1.184 §9 / 1.187 §9: the tenant has the video block (fail-closed: a legacy config without enabledFeatures stays off) */
      isOnlineMeetingEnabled(): boolean {
        return isVideoEnabledIn(store.appStore.appConfig()?.enabledFeatures);
      },

      /**
       * «Online teilnehmen» (spec 1.184 §7): fetches the pass on click; a refusal shows as a toast, else the
       * call opens (embedded, or in a new tab on iOS native when the embed is switched off).
       */
      async joinOnlineMeeting(calEventKey: string): Promise<void> {
        if (!calEventKey) return;
        await store.onlineMeetingLauncher.join(calEventKey);
      },

      /**
       * The group whose chat an event links to, undefined for no link (spec 1.138 §3).
       * `enabledFeatures` undefined means a legacy tenant, which has every block.
       */
      chatGroupOf(calevent: CalEventModel): GroupModel | undefined {
        const enabled = store.appStore.appConfig().enabledFeatures;
        if (enabled && !enabled.includes('chat')) return undefined;
        const groupKey = getCaleventGroupKey(calevent.calendars, store.calendarsResource.value() ?? []);
        if (!groupKey) return undefined;
        const group = store.appStore.getGroup(groupKey);
        const isMember = (store.membershipsForCurrentUserResource.value() ?? []).includes(`group.${groupKey}`);
        return canOpenGroupChat(group, isMember, store.currentUser()) ? group : undefined;
      },

      async openGroupChat(calevent: CalEventModel): Promise<void> {
        const group = this.chatGroupOf(calevent);
        if (!group) return;
        // 1.107: while the chat is blocked, show the admin's message instead of trying
        if (this.isChatBlocked()) {
          await this.showChatBlockedNotice();
          return;
        }
        await navigateByUrl(store.router, '/private/chat/c-contentpage', { selectedRoom: groupChatRoomParam(group) });
      },

      /** @param before the stored version, for the organiser reminder (spec 1.226): a moved date re-arms it */
      async update(calevent: CalEventModel, readOnly = true, before?: CalEventModel): Promise<boolean> {
        if (readOnly === true) return false;
        Object.assign(calevent, withOrganiserReminder(calevent, before, store.currentUser()?.personKey));
        if (calevent.periodicity === 'once' || (!!before && !!calevent.seriesId && isOrganiserOnlyEdit(before, calevent))) {
          await store.calEventService.update(calevent, store.currentUser());
        } else if (!calevent.seriesId) { // a single event turned into a series
          await this.convertEventToSeries(calevent);
        } else {  // series
          const regressionType = await this.askForRegressionType();
          if (!regressionType) return false;
          if (regressionType === 'current') {
            await this.decoupleEventFromSeries(calevent);
          } else { // future or all
            await this.updateEventSeries(calevent, regressionType);
          }
        }
        return true;
      },

     async delete(calevent: CalEventModel, readOnly = true): Promise<void> {
        if (readOnly) return;
        // an event of a locked course cannot be archived (spec 1.132 §6.1): say so before asking to confirm. A series
        // is checked again over the occurrences it would remove (deleteEventSeries) — the scope decides which.
        if (calevent.periodicity === 'once' && await this.refuseLockedCourseRemoval([calevent])) return;
        const result = await confirm(store.alertController, store.i18n.delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (result === true) {
          if (calevent.periodicity === 'once') {
            await store.calEventService.delete(calevent,  store.currentUser());
            await this.archiveInvitationsOf([calevent.okey]);
          } else { // recurring event
            const regressionType = await this.askForRegressionType('delete');
            if (!regressionType) return;
            if (regressionType === 'current') {
              if (await this.refuseLockedCourseRemoval([calevent])) return;
              await store.calEventService.delete(calevent,  store.currentUser());
              await this.archiveInvitationsOf([calevent.okey]);
            } else { // future or all
              await this.deleteEventSeries(calevent, regressionType);
            }
          }
          this.reload();
        }
      },

      async quickEntry(calevent: CalEventModel): Promise<void> {
        await store.calEventService.create(calevent, store.currentUser());
      },

      /**
       * Warns before a second event is created on a slot that is already taken, and lets the user
       * decide. This is the guard that would have stopped the 2026-06-10 '4X-Dienstag' incident:
       * three series for the same training, created within one hour, because each attempt looked
       * like it had failed.
       *
       * Reads the tenant's live events straight from Firestore rather than from `calEvents()` —
       * that list is narrowed by the selected calendar, the past/upcoming filters and `maxEvents`,
       * so the very duplicate we are hunting could be missing from it. The read costs one query and
       * only happens when an event is actually created.
       *
       * A series is represented by its first occurrence: if that one collides, so does the series.
       *
       * @returns true when the caller may proceed (no conflict, or the user confirmed anyway)
       */
      async confirmNoDuplicate(candidate: CalEventModel): Promise<boolean> {
        try {
          // the slot key includes the date: reading that one day is enough (1.197)
          const live = await store.firestoreService.getDataOnce<CalEventModel>(CalEventCollection,
            [...getSystemQuery(store.tenantId()), { key: 'startDate', operator: '==', value: candidate.startDate }], 'none');
          const conflicts = findConflictingCalEvents(candidate, live);
          if (conflicts.length === 0) return true;
          const slots = conflicts
            .map(e => `${prettyFormatDate(e.startDate)} ${e.startTime} (${(e.calendars ?? []).join(', ') || '—'})`)
            .join(', ');
          return await confirm(store.alertController,
            fill(store.i18n.create_duplicate(), { name: candidate.name, slots }),
            store.i18n.ok(), store.i18n.cancel(), true);
        } catch (ex) {
          // A warning must never block a legitimate save: if the lookup fails, let the user through.
          console.warn('CalEventStore.confirmNoDuplicate: duplicate check skipped:', ex);
          return true;
        }
      },

      /******************************* CRUD on calevent series *************************************** */
      /**
       * Loads all live occurrences of a series straight from Firestore, sorted by date.
       * Series writes must NOT read from calEvents(): that list is already narrowed by the
       * selected calendar, showPastEvents/showUpcomingEvents and maxEvents, so operating on it
       * silently skips occurrences (by default every past one).
       */
      async loadSeriesEvents(seriesId: string): Promise<CalEventModel[]> {
        if (!seriesId || seriesId.length === 0) return [];
        const query = getSystemQuery(store.tenantId());
        query.push({ key: 'seriesId', operator: '==', value: seriesId });
        const events = await store.firestoreService.getDataOnce<CalEventModel>(CalEventCollection, query, 'none');
        return events.sort((a, b) => compareDate(a.startDate, b.startDate));
      },

      /**
       * Archives every invitation pointing at one of the given events. Invitations are per
       * occurrence (caleventKey), so archiving an occurrence without them leaves them dangling.
       * @param batch an open batch to join, or undefined to commit on its own
       */
      async archiveInvitationsOf(eventKeys: string[], batch?: WriteBatch): Promise<void> {
        if (eventKeys.length === 0) return;
        const orphans = await store.invitationService.readOfCalevents(eventKeys);
        if (orphans.length === 0) return;
        const addWrites = (target: WriteBatch): void => {
          for (const inv of orphans) {
            target.update(doc(store.firestoreService.firestore, `${InvitationCollection}/${inv.okey}`), { isArchived: true });
          }
        };
        if (batch) addWrites(batch);
        else await store.firestoreService.commitBatch('archiveInvitationsOf', addWrites);
      },

      /**
       * Calculates the dates of a series and reports the two ways it can fail (empty range,
       * too many occurrences) instead of writing a truncated or empty series.
       */
      getSeriesDates(startDate: string, repeatUntilDate: string, periodicity: string): string[] | undefined {
        const dates = calculateRecurringDates(startDate, repeatUntilDate, periodicity);
        if (dates.length === 0) {
          error(store.toastController, `CalEventStore: no dates between ${startDate} and ${repeatUntilDate} for periodicity '${periodicity}'.`);
          return undefined;
        }
        if (dates.length > MAX_DATES_PER_SERIES) {
          error(store.toastController, `CalEventStore: calculated dates (${dates.length}) exceed maximum allowed (${MAX_DATES_PER_SERIES}).`);
          return undefined;
        }
        return dates;
      },

      async createNewEventSeries(calevent: CalEventModel): Promise<OrganiserTarget> {
        const target: OrganiserTarget = { keys: [], dates: [] };
        const dates = this.getSeriesDates(calevent.startDate, calevent.repeatUntilDate, calevent.periodicity);
        if (!dates) return target;
        if (await this.refuseLockedCourse(courseKeysOf([calevent]), 'add')) return target;
        calevent.seriesId = generateRandomString(18); // all members of the series will get this seriesId plus an index as their okey
        let index = 0;
        let written = 0;
        for (const date of dates) {
          const okey = calevent.seriesId + pad(index, 2);
          const inst = withOrganiserReminder({ ...structuredClone(calevent), startDate: date, endDate: shiftCaleventEndDate(calevent, date), okey, attendees: [], ...resetActivity(), ...resetAttendance() });
          if (await store.calEventService.create(inst, store.currentUser())) written++;
          target.keys.push(okey);
          target.dates.push(date);
          index++;
        }
        if (written > 0) store.calEventService.logSeriesActivity('series-create',
          `${calevent.seriesId}: ${calevent.name}, ${getWrittenCountLabel(written, dates.length)}x ${calevent.periodicity} ${dates[0]}..${dates[dates.length - 1]}`,
          store.currentUser());
        return target;
      },

      /**
       * Turns an existing single event into the first occurrence of a new series: the original
       * document keeps its key (and with it its attendees and invitations), the remaining
       * occurrences are created next to it.
       */
      async convertEventToSeries(calevent: CalEventModel): Promise<OrganiserTarget> {
        const target: OrganiserTarget = { keys: [], dates: [] };
        const dates = this.getSeriesDates(calevent.startDate, calevent.repeatUntilDate, calevent.periodicity);
        if (!dates) return target;
        if (await this.refuseLockedCourse(courseKeysOf([calevent]), 'add')) return target;
        calevent.seriesId = generateRandomString(18);
        let written = await store.calEventService.update(calevent, store.currentUser()) ? 1 : 0;
        target.keys.push(calevent.okey);
        target.dates.push(calevent.startDate);
        let index = 1;
        for (const date of dates.slice(1)) { // dates[0] is the original event's own date
          const okey = calevent.seriesId + pad(index, 2);
          if (await store.calEventService.create(withOrganiserReminder({ ...structuredClone(calevent), startDate: date, endDate: shiftCaleventEndDate(calevent, date), okey, attendees: [], ...resetActivity(), ...resetAttendance() }), store.currentUser())) written++;
          target.keys.push(okey);
          target.dates.push(date);
          index++;
        }
        if (written > 0) store.calEventService.logSeriesActivity('series-create',
          `${calevent.seriesId}: ${calevent.name}, aus Einzeltermin ${calevent.okey}, ${getWrittenCountLabel(written, dates.length)}x ${calevent.periodicity} ${dates[0]}..${dates[dates.length - 1]}`,
          store.currentUser());
        return target;
      },

      async decoupleEventFromSeries(calevent: CalEventModel): Promise<void> {
        // make this event a single event, not part of a series anymore
        calevent.seriesId = '';
        calevent.periodicity = 'once';
        await store.calEventService.update(calevent, store.currentUser());
      },

      /**
       * Applies an edit to a series and reconciles its occurrences with the edited recurrence
       * rule: a longer range creates the missing occurrences, a shorter one archives the surplus
       * (together with their invitations), a moved start date shifts the whole affected range.
       * Only the shared fields are propagated — attendees stay with their occurrence.
       */
      async updateEventSeries(calevent: CalEventModel, scope: 'future' | 'all'): Promise<OrganiserTarget> {
        const target: OrganiserTarget = { keys: [], dates: [] };
        const series = await this.loadSeriesEvents(calevent.seriesId);
        if (series.length === 0) return target;
        const original = series.find(e => e.okey === calevent.okey);
        // the edited occurrence may have been moved; shift the whole affected range by the same delta
        const dayShift = original ? getDayDiff(original.startDate, calevent.startDate) : 0;
        // 'future' cuts at the occurrence's STORED date — the new one may lie before or after it
        const cutoff = original?.startDate ?? calevent.startDate;
        const affected = scope === 'all' ? series : series.filter(e => isAfterOrEqualDate(e.startDate, cutoff));
        if (affected.length === 0) return target;

        const anchor = addDuration(affected[0].startDate, { days: dayShift });
        const dates = this.getSeriesDates(anchor, calevent.repeatUntilDate, calevent.periodicity);
        if (!dates) return target;
        const plan = planSeriesReconcile(affected, dates);

        // shortening archives occurrences; on a locked course the rules deny that (spec 1.132 §6.1). Changes that
        // only update the occurrences stay allowed, so only archives and creates are checked.
        // Creating occurrences carries the edited event's courseKey, which the rules deny on a locked course as well —
        // and the update batch below commits first, so check both before any write.
        const touched = seriesPlanCourseKeys(plan, calevent.courseKey);
        if (await this.refuseLockedCourse(touched.removal, 'remove')) return target;
        if (await this.refuseLockedCourse(touched.addition, 'add')) return target;

        // shortening archives occurrences; one with confirmed attendance has already been reported
        const confirmedDropped = confirmedOccurrences(plan.archives);
        if (confirmedDropped.length > 0) {
          const proceed = await confirm(store.alertController,
            fill(store.i18n.series_archive_confirmed_warning(), { dates: confirmedDropped.map(e => prettyFormatDate(e.startDate)).join(', ') }),
            store.i18n.ok(), store.i18n.cancel(), true);
          if (!proceed) return target;
        }

        // ponytail: one batch, so a series reconcile is capped at Firestore's 500 writes
        // (~100 occurrences + their invitations). Chunk the commits if that ceiling is ever hit.
        // courseKey goes to the siblings only when THIS edit changed it: a mixed series keeps each occurrence's own
        const withCourseKey = courseKeyChanged(calevent, original);
        // spec 1.226: same rule for the organiser — each date of a rotation keeps its own unless this edit changed it
        const withOrganiser = organiserChanged(calevent, original);
        await store.firestoreService.commitBatch('updateEventSeries', async (batch) => {
          for (const { event, startDate } of plan.updates) {
            const ref = doc(store.firestoreService.firestore, `${CalEventCollection}/${event.okey}`);
            batch.update(ref, getSeriesUpdateFields(calevent, startDate, withCourseKey, withOrganiser, event));
            if (withOrganiser) { target.keys.push(event.okey); target.dates.push(startDate); }
          }
          for (const dropped of plan.archives) {
            const ref = doc(store.firestoreService.firestore, `${CalEventCollection}/${dropped.okey}`);
            batch.update(ref, { isArchived: true });
          }
          await this.archiveInvitationsOf(plan.archives.map(e => e.okey), batch);
        });

        // new occurrences are brand-new documents: no attendees and no invitations are inherited
        const taken = new Set(series.map(e => e.okey));
        let index = series.length;
        let written = 0;
        for (const date of plan.creates) {
          while (taken.has(calevent.seriesId + pad(index, 2))) index++;
          const okey = calevent.seriesId + pad(index, 2);
          taken.add(okey);
          if (await store.calEventService.create(withOrganiserReminder({ ...structuredClone(calevent), startDate: date, endDate: shiftCaleventEndDate(calevent, date), okey, attendees: [], ...resetActivity(), ...resetAttendance(), isArchived: false }), store.currentUser())) written++;
          target.keys.push(okey);
          target.dates.push(date);
        }

        // The reconcile itself leaves no trace otherwise — the updates above are one batch.
        // This is the entry that was missing when the '4X-Dienstag' series was silently rewritten.
        store.calEventService.logSeriesActivity('series-update',
          `${calevent.seriesId}: ${calevent.name}, scope=${scope}, ${plan.updates.length} geaendert, ${plan.archives.length} archiviert, ${getWrittenCountLabel(written, plan.creates.length)} neu, bis ${calevent.repeatUntilDate}`,
          store.currentUser());
        return target;
      },

      async askForRegressionType(mode: 'update' | 'delete' = 'update'): Promise<'current' | 'future' | 'all' | undefined> {
        const i18n = mode === 'delete' ? {
          title: store.i18n.delete_series_label(),
          intro: store.i18n.delete_series_intro(),
          current: store.i18n.delete_series_current(),
          future: store.i18n.delete_series_future(),
          all: store.i18n.delete_series_all()
        } : {
          title: store.i18n.update_series_label(),
          intro: store.i18n.update_series_intro(),
          current: store.i18n.update_series_current(),
          future: store.i18n.update_series_future(),
          all: store.i18n.update_series_all()
        };
        const modal = await store.modalController.create({
          component: RegressionSelectionModal,
          componentProps: { i18n }
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss();
        if (role === 'confirm' && data) {
          if (data === 'current' || data === 'future' || data === 'all') {
            return data;
          }
        }
        return undefined;
      },

      async deleteEventSeries(calevent: CalEventModel, scope: 'future' | 'all'): Promise<void> {
        const series = await this.loadSeriesEvents(calevent.seriesId);
        if (series.length === 0) return;
        const doomed = scope === 'all' ? series : series.filter(e => isAfterOrEqualDate(e.startDate, calevent.startDate));
        if (doomed.length === 0) return;
        if (await this.refuseLockedCourseRemoval(doomed)) return;
        await store.firestoreService.commitBatch('deleteEventSeries', async (batch) => {
          for (const inst of doomed) {
            const ref = doc(store.firestoreService.firestore, `${CalEventCollection}/${inst.okey}`);
            batch.update(ref, { isArchived: true }); // never spread the model back in — it carries okey, which must not be stored
          }
          await this.archiveInvitationsOf(doomed.map(e => e.okey), batch);
        });
        store.calEventService.logSeriesActivity('series-delete',
          `${calevent.seriesId}: ${calevent.name}, scope=${scope}, ${doomed.length} archiviert ab ${doomed[0].startDate}`,
          store.currentUser());
      },

      /******************************* invitations *************************************** */

      /**
       * Personen zu genau DIESEM Vorkommen einladen — mehrere auf einmal, mit einer gemeinsamen
       * Nachricht (Spec „Offene Anlaesse", Entscheidungen 8+11).
       *
       * Pro Person entsteht ein eigenes Einladungsdokument (der Antwortzustand wird pro Person
       * gefuehrt), aber nur EIN Schreibvorgang auf den Anlass: alle neuen `'invited'`-Eintraege
       * werden gefaltet, sonst wuerde jede Person den Anlass einzeln ueberschreiben und die
       * vorherigen Eintraege verlieren.
       *
       * Die Auswahl bietet zuerst registrierte Benutzer an, dann alle uebrigen Personen (diese
       * erhalten die Einladung per E-Mail), und niemanden, der schon auf dem Anlass
       * steht — wer eingeladen ist oder zugesagt hat, ist bereits Teilnehmer.
       */
      async invitePersons(calevent: CalEventModel, readOnly = true): Promise<void> {
        if (readOnly) return;
        const currentUser = store.currentUser();
        if (!currentUser) return;
        const excludeKeys = [
          currentUser.personKey ?? '',
          ...(calevent.attendees ?? []).map(attendee => attendee.person.key),
        ].filter(key => key.length > 0);

        const { InvitePersonsModal } = await import('@okr/relationship-invitation-ui');
        // typed on purpose: componentProps is an untyped record, so a renamed or missing i18n key
        // would otherwise only surface as 'is not a function' when the modal renders
        const i18n: InvitePersonsI18n = store.i18n;
        const modal = await store.modalController.create({
          component: InvitePersonsModal,
          componentProps: { i18n, currentUser, tenantId: store.tenantId(), excludeKeys },
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss<InvitePersonsFormData>();
        if (role !== 'confirm' || !data || data.invitees.length === 0) return;

        try {
          const key = generateRandomString(18);
          let attendees: Attendee[] = [];
          // a transaction, not a batch: the attendee list is extended from the STORED one; the copy on screen
          // may be days old and would erase every answer given since it was loaded (2026-12-17)
          await store.firestoreService.runTransactionWithRetry('invitePersons', async (transaction) => {
            const eventRef = doc(store.firestoreService.firestore, `${CalEventCollection}/${calevent.okey}`);
            const snapshot = await transaction.get(eventRef);   // every read before the first write
            if (!snapshot.exists()) throw new Error(`calevent ${calevent.okey} does not exist`);
            attendees = (snapshot.data() as CalEventModel).attendees ?? [];
            data.invitees.forEach((avatar, index) => {
              const inv = new InvitationModel(store.tenantId());
              inv.inviteeKey = extractSecondPartOfOptionalTupel(avatar.key);
              inv.inviteeFirstName = avatar.name1;
              inv.inviteeLastName = avatar.name2;
              inv.notes = data.message;
              inv.inviterKey = currentUser.personKey || '';
              inv.inviterFirstName = currentUser.firstName || '';
              inv.inviterLastName = currentUser.lastName || '';
              inv.caleventKey = calevent.okey;
              inv.name = calevent.name;
              inv.date = calevent.startDate;
              inv.sentAt = getTodayStr(DateFormat.StoreDateTime);   // the transaction bypasses InvitationService.create()
              inv.index = getInvitationIndex(inv);   // same format as InvitationService.create()
              transaction.set(doc(store.firestoreService.firestore, `${InvitationCollection}/${key + pad(index, 2)}`),
                removeKeyFromOkrModel(structuredClone(inv)));
              attendees = addInvitedAttendee(attendees, { ...avatar, key: inv.inviteeKey });
            });
            transaction.update(eventRef, { attendees });
          });
          calevent.attendees = attendees;
          await showToast(store.toastController, fill(store.i18n.invite_persons_conf(), { count: data.invitees.length }));
        } catch (e) {
          warn(`CalEventStore.invitePersons: ${(e as Error).message}`);
          await showToast(store.toastController, store.i18n.invite_persons_error());
        }
      },

      /**
       * «Gast per E-Mail einladen»: ein Gast ohne Konto bekommt den Link per E-Mail. Den Gast legt
       * die Funktion `inviteGuestByEmail` an (Spec 1.191 §5); hier wird nur gesammelt, aufgerufen
       * und das Ergebnis als Hinweis gezeigt.
       */
      /**
       * Spec 1.226: after a save that made somebody organiser, ask whether to tell them. The text is prefilled
       * and editable; `notifyCaleventOrganiser` sends it over the person's own channels. One question per new
       * organiser; the editor themself is never asked about.
       */
      async offerOrganiserMessage(before: CalEventModel | undefined, after: CalEventModel, target: OrganiserTarget): Promise<void> {
        if (target.keys.length === 0) return;
        const keys = newOrganiserKeys(before, after, store.currentUser()?.personKey ?? '');
        if (keys.length === 0) return;
        const dates = [...new Set(target.dates)].sort().map(d => prettyFormatDate(d));
        const fn = httpsCallable<
          { caleventKeys: string[]; personKeys: string[]; message: string },
          { ok: true; reached: number } | { ok: false; reason: 'not-allowed' | 'invalid' }
        >(getFunctions(activeFirebaseApp(), 'europe-west6'), 'notifyCaleventOrganiser');
        for (const key of keys) {
          const person = (after.responsiblePersons ?? []).find(p => p.key === key);
          if (!person) continue;
          const name = [person.name1, person.name2].filter(Boolean).join(' ');
          const alert = await store.alertController.create({
            header: store.i18n.organiser_message_title(),
            message: fill(store.i18n.organiser_message_intro(), { name }),
            inputs: [{ name: 'message', type: 'textarea', value: organiserMessageDraft(store.i18n.organiser_message_draft(), person.name1 ?? '', after.name, dates) }],
            buttons: [
              { text: store.i18n.organiser_message_skip(), role: 'cancel' },
              { text: store.i18n.organiser_message_send(), role: 'confirm' },
            ],
          });
          await alert.present();
          const { data, role } = await alert.onDidDismiss<{ values?: { message?: string } }>();
          const message = (data?.values?.message ?? '').trim();
          if (role !== 'confirm' || !message) continue;
          try {
            const { data: result } = await fn({ caleventKeys: target.keys.slice(0, 100), personKeys: [key], message: message.slice(0, ORGANISER_MESSAGE_MAX) });
            const text = result.ok
              ? (result.reached > 0 ? store.i18n.organiser_message_sent() : store.i18n.organiser_message_unreachable())
              : store.i18n.organiser_message_error();
            await showToast(store.toastController, fill(text, { name }));
          } catch (e) {
            warn(`CalEventStore.offerOrganiserMessage: ${(e as { code?: string }).code ?? 'error'}`);
            await showToast(store.toastController, store.i18n.organiser_message_error());
          }
        }
      },

      async inviteGuest(calevent: CalEventModel): Promise<void> {
        if (!store.currentUser()) return;
        const { InviteGuestModal } = await import('@okr/relationship-invitation-ui');
        // typed on purpose, see invitePersons
        const i18n: InviteGuestI18n = store.i18n;
        const modal = await store.modalController.create({
          component: InviteGuestModal,
          componentProps: { i18n },
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss<InviteGuestFormData>();
        if (role !== 'confirm' || !data) return;

        const name = `${data.firstName.trim()} ${data.lastName.trim()}`.trim();
        try {
          const fn = httpsCallable<
            { caleventKey: string; firstName: string; lastName: string; email: string; note?: string },
            { ok: true } | { ok: false; reason: 'not-allowed' | 'event-over' | 'already-invited' | 'invalid' }
          >(getFunctions(activeFirebaseApp(), 'europe-west6'), 'inviteGuestByEmail');
          const note = data.message.trim();
          const { data: result } = await fn({
            caleventKey: calevent.okey,
            firstName: data.firstName.trim(),
            lastName: data.lastName.trim(),
            email: data.email.trim(),
            ...(note ? { note } : {}),
          });
          if (result.ok) {
            await showToast(store.toastController, fill(store.i18n.invite_guest_conf(), { name }));
            return;
          }
          switch (result.reason) {
            case 'already-invited':
              await showToast(store.toastController, fill(store.i18n.invite_guest_already(), { name }));
              break;
            case 'event-over':
              await showToast(store.toastController, store.i18n.invite_guest_event_over());
              break;
            case 'not-allowed':
              await showToast(store.toastController, store.i18n.invite_guest_not_allowed());
              break;
            default:
              await showToast(store.toastController, store.i18n.invite_guest_error());
          }
        } catch (e) {
          warn(`CalEventStore.inviteGuest: ${(e as { code?: string }).code ?? 'error'}`);
          const limited = (e as { code?: string }).code === 'functions/resource-exhausted';
          await showToast(store.toastController, limited ? store.i18n.invite_guest_limit() : store.i18n.invite_guest_error());
        }
      },

      /******************************* subscriptions *************************************** */
      async subscribe(calEvent: CalEventModel): Promise<void> {
        await this.changeOwnAttendance(calEvent, 'accepted');
      },

      async unsubscribe(calEvent: CalEventModel): Promise<void> {
        await this.changeOwnAttendance(calEvent, 'declined');
      },

      /**
       * Sets the current user's attendance on the given event.
       *
       * Seit 2026-09 gibt es dafuer genau einen Ort: `calevent.attendees` (Spec „Offene Anlaesse",
       * Entscheidung 3). Ob jemand Mitglied ist oder eingeladen wurde, entscheidet darueber, ob er
       * antworten DARF (`canAttendCalevent`) — nicht darueber, wo die Antwort liegt.
       *
       * Haelt der Benutzer eine Einladung, wird sie zusaetzlich beantwortet: sie traegt die
       * Antwortspur (Zeitstempel und Kommentar) und speist das Abzeichen der offenen Einladungen.
       * Die Anwesenheit selbst schreibt in beiden Faellen dieselbe Methode.
       */
      async changeOwnAttendance(calEvent: CalEventModel, newState: 'accepted' | 'declined'): Promise<void> {
        if (calEvent.isLocked) {
          await notify(store.alertController, store.i18n.locked_title(), store.i18n.locked_hint(), store.i18n.ok());
          return;
        }
        if (isAttendanceClosed(calEvent)) return;   // past or cancelled: the ActionSheet offers nothing
        const inv = store.invitations().find(inv => inv.caleventKey === calEvent.okey);
        if (inv) {
          await this.changeInvitationState(inv, newState);   // stamps the invitation AND the attendee
        } else {
          await this.changeAttendanceState(calEvent, newState);
        }
      },

      /**
       * Records the current user's own attendance in the event's `attendees`.
       *
       * Two rules exist only because of the participant cap (`maxAttendees`), which is derived from
       * ARRAY ORDER — the first `maxAttendees` accepted entries are confirmed, the rest wait
       * (`splitAttendees`). Both live in `applyAttendanceFor`, which a sign-up for a grantor uses too:
       *
       * - Someone accepting from a non-accepted state is moved to the END of the list. Editing their
       *   old entry in place would let a member who declined and later changed their mind reclaim
       *   their original early position and silently push a confirmed attendee onto the waiting
       *   list. Re-joining a queue means joining at the back.
       * - When the event was already full before this write, the user is told they landed on the
       *   waiting list. Their sign-up is still recorded — the message announces the position, it
       *   does not refuse the entry.
       */
      async changeAttendanceState(calEvent: CalEventModel, newState: 'accepted' | 'declined'): Promise<void> {
        const currentUser = store.currentUser();
        if (!currentUser) return;
        // an existing entry keeps its stored person; only a new one needs the current user's avatar
        const subject = getAttendee(calEvent, currentUser.personKey ?? '')?.person ?? getAvatarInfoForCurrentUser(currentUser);
        if (!subject) return;
        // the cap is read BEFORE the write: afterwards this user is part of the accepted count
        let waitlisted = false;
        // computed from the STORED list, never from calEvent.attendees: a stale copy would erase every answer
        // given since it was loaded (2026-12-17). A field write: attendance fields must never ride along.
        const written = await store.appStore.firestoreService.updateFieldsFromStored<CalEventModel>(CalEventCollection, calEvent.okey, stored => {
          const result = applyAttendanceFor(stored.attendees, subject, newState, subject.key, stored.maxAttendees);
          waitlisted = result.waitlisted;
          return { attendees: result.attendees };
        }, store.i18n.update_error());
        if (!written) return;
        calEvent.attendees = written['attendees'] as Attendee[];
        await showToast(store.toastController, store.i18n.update_conf());
        if (waitlisted) await showToast(store.toastController, store.i18n.attendance_waitlist_hint());
      },

      /** The grantors I may sign up or off for on this event (spec 1.180 §5.2), each with their current state. */
      grantorAttendOptions(calEvent: CalEventModel): { key: string; name: string; state: string }[] {
        return store.grantorAttendance.options(calEvent);
      },

      /** Signs a grantor up for, or off from, an event under a family Vollmacht — see GrantorAttendanceService. */
      async changeAttendanceFor(calEvent: CalEventModel, grantorKey: string, newState: 'accepted' | 'declined'): Promise<void> {
        await store.grantorAttendance.changeAttendanceFor(calEvent, grantorKey, newState);
      },

      /**
       * Answer an invitation from the calevent action sheet. Routed through InvitationService so the
       * answer is stamped and commented exactly as it is everywhere else; a locked invitation is
       * refused and the user told why rather than silently ignored.
       *
       * Die Einladung ist NICHT die Antwortquelle (Spec „Offene Anlaesse", Entscheidung 3): sie
       * haelt die Bitte und die Antwortspur, gelesen wird die Anwesenheit ueberall aus
       * `calevent.attendees`. Den Eintrag dorthin schreibt `InvitationService.respond` selbst —
       * dort, wo jede Antwort ohnehin durchlaeuft, statt in jedem Store einzeln.
       */
      async changeInvitationState(invitation: InvitationModel, newState: 'pending' | 'accepted' | 'declined'): Promise<void> {
        const currentUser = store.currentUser();
        if (!currentUser) return;
        if (invitation.isLocked) {
          await notify(store.alertController, store.i18n.invitation_locked_title(), store.i18n.invitation_locked_hint(), store.i18n.ok());
          return;
        }
        await store.invitationService.respond(invitation, newState, currentUser);
      },

      /*------------------------- calevent lock ---------------------------------*/
      /**
       * Freeze or release the whole event (organiser/eventAdmin action): while locked, neither
       * attendance nor invitation responses can be changed by anyone. Distinct from
       * {@link lockInvitations}, which only freezes invitation responses.
       */
      async toggleCaleventLock(calevent: CalEventModel, isLocked: boolean): Promise<void> {
        const confirmed = await confirm(store.alertController,
          isLocked ? store.i18n.lock_confirm() : store.i18n.unlock_confirm(),
          store.i18n.ok(), store.i18n.cancel(), true);
        if (!confirmed) return;
        const key = await store.appStore.firestoreService.updateFields(CalEventCollection, calevent.okey, { isLocked }, store.i18n.update_error());
        if (key) await showToast(store.toastController, isLocked ? store.i18n.lock_conf() : store.i18n.unlock_conf());
      },

      /*------------------------- trainer work (spec 1.167 §7.3) ---------------------------------*/
      /**
       * The caller's trainer agreements, read once per store and person. A failed QUERY (denied, offline) arrives as
       * `[]` — `searchData` turns errors into an empty list and the service cannot tell them apart — so it is cached as
       * «no agreements» for the store's lifetime (the action reappears when the calendar page is rebuilt). Only a
       * rejected load, e.g. a lazy chunk that could not be fetched, is dropped so the next ActionSheet asks again.
       */
      loadTrainerAgreements(personKey: string): Promise<TrainerAgreementModel[]> {
        const cache = store.trainerAgreements;
        if (!cache.load || cache.personKey !== personKey) {
          cache.personKey = personKey;
          cache.load = (async () => {
            const service = await store.trainerBillingService();
            return firstValueFrom(service.myAgreements(personKey));
          })();
          // only a rejected load (e.g. the lazy chunk could not be fetched) is dropped for a retry
          cache.load.catch(() => { if (cache.personKey === personKey) cache.load = undefined; });
        }
        return cache.load;
      },

      /**
       * What «Einsatz erfassen» offers at `calevent`, or undefined (no action): the caller has no agreement active on
       * the event's date in a tenant of the event. Asked when the ActionSheet opens — never with the list — and the
       * agreements are read only on the first one; the entries of the event only when an agreement fits.
       */
      async recordWorkContext(calevent: CalEventModel): Promise<RecordWorkContext | undefined> {
        const personKey = store.currentUser()?.personKey;
        if (!personKey || !calevent.okey || calevent.state === 'proposed') return undefined;
        try {
          const allAgreements = await this.loadTrainerAgreements(personKey);
          if (allAgreements.length === 0) return undefined;
          const { recordableAgreements } = await import('@okr/finance-trainer-billing-util');
          const agreements = recordableAgreements(allAgreements, calevent);
          if (agreements.length === 0) return undefined;
          const service = await store.trainerBillingService();
          const entries = await firstValueFrom(service.entriesOfEvent(personKey, calevent.okey));
          return { agreements, allAgreements, entries };
        } catch (ex) {
          warn(`CalEventStore.recordWorkContext: no work action offered: ${ex}`);
          return undefined;
        }
      },

      /**
       * «Einsatz erfassen / bearbeiten»: opens the work entry modal prefilled from the event (a stored entry as it is),
       * its date limited to the event's days, and saves on `confirm`. With several entries at the event, the trainer
       * page opens instead. Saving a new entry on a course event also records the trainer as present leader.
       */
      async recordWork(calevent: CalEventModel, context: RecordWorkContext): Promise<void> {
        const personKey = store.currentUser()?.personKey;
        if (!personKey) return;
        if (context.entries.length > 1) {
          await navigateByUrl(store.router, '/trainer-billing/me');
          return;
        }
        try {
          const util = await import('@okr/finance-trainer-billing-util');
          const service = await store.trainerBillingService();
          const stored = context.entries[0];
          let entry: WorkEntryModel;
          let agreements: TrainerAgreementModel[];
          if (stored) {
            entry = stored;
            agreements = context.allAgreements.filter(a => a.okey === stored.agreementKey);   // a stored entry keeps its agreement
          } else {
            const agreement = context.agreements[0];
            const monthEntries = await firstValueFrom(service.myEntries(personKey, util.monthOf(calevent.startDate)));
            entry = util.workEntryForEvent(calevent, agreement, util.lastServiceKeyOf(monthEntries, agreement.okey), personKey);
            agreements = context.agreements;
          }
          const range = util.eventDateRange(calevent);
          const { WorkEntryEditModal } = await import('@okr/finance-trainer-billing-ui');
          const modal = await store.modalController.create({
            component: WorkEntryEditModal,
            componentProps: { entry, agreements, booksLabels: this.booksLabels(agreements), minDate: range.from, maxDate: range.to },
          });
          await modal.present();
          const { data, role } = await modal.onDidDismiss<WorkEntryModel>();
          if (role !== 'confirm' || !data) return;
          const key = await service.saveEntry(data, agreements.find(a => a.okey === data.agreementKey));
          if (!key || stored) return;
          // the entry is saved: a failed attendance write only warns, it must not report the entry as unsaved
          try {
            await this.recordCourseLeader(calevent, personKey);
          } catch (ex) {
            warn(`CalEventStore.recordWork: attendance of ${personKey} on ${calevent.okey} not written: ${ex}`);
          }
        } catch (ex) {
          warn(`CalEventStore.recordWork: ${ex}`);
          error(store.toastController, store.i18n.work_error());
        }
      },

      /** Display names of the books of `agreements`: the org of the books, else the id (as on the trainer page). */
      booksLabels(agreements: TrainerAgreementModel[]): Record<string, string> {
        const labels: Record<string, string> = {};
        for (const a of agreements) {
          if (a.accountingTenantId) labels[a.accountingTenantId] = store.appStore.getOrg(a.accountingTenantId)?.name || a.accountingTenantId.toUpperCase();
        }
        return labels;
      },

      /**
       * A trainer of the event's course who recorded his work there was there: his own `attendance.<personKey>` becomes
       * present leader (course attendance write path, one field path). Never the confirmation; nothing when the event
       * has no course, the course is locked, the caller is not one of its trainers or is already recorded so.
       */
      async recordCourseLeader(calevent: CalEventModel, personKey: string): Promise<void> {
        if (!calevent.courseKey) return;
        const current = calevent.attendance?.[personKey];
        if (current?.presence === 'present' && current.function === 'leader') return;
        const user = store.currentUser();
        const person = user ? getAvatarInfoForCurrentUser(user) : undefined;
        if (!person) return;
        const courseService = await store.courseService();
        const course = await firstValueFrom(courseService.read(calevent.courseKey));
        if (!course || course.isLocked || !(course.trainerKeys ?? []).includes(personKey)) return;
        await courseService.writeAttendance(calevent.okey, [{
          person, presence: 'present', function: 'leader', by: personKey, at: getTodayStr(DateFormat.StoreDateTime),
        }]);
      },

      /*------------------------- invitation lock ---------------------------------*/
      /** Every live invitation of one calevent — the set the lock action operates on. */
      async loadInvitationsOf(calevent: CalEventModel): Promise<InvitationModel[]> {
        return this.loadInvitationsFor([calevent.okey]);
      },

      /**
       * True when the event's responses are frozen. An event without invitations counts as
       * unlocked, so the action sheet offers 'lock' rather than a pointless 'unlock'.
       */
      areInvitationsLocked(invitations: InvitationModel[]): boolean {
        return invitations.length > 0 && invitations.every(inv => inv.isLocked === true);
      },

      /**
       * Freeze or release the responses to every invitation of an event (organiser action). The
       * organiser confirms first: locking takes the answer away from everyone invited.
       */
      async lockInvitations(calevent: CalEventModel, isLocked: boolean): Promise<void> {
        const invitations = await this.loadInvitationsOf(calevent);
        if (invitations.length === 0) return;
        const confirmed = await confirm(store.alertController,
          isLocked ? store.i18n.invitation_lock_confirm() : store.i18n.invitation_unlock_confirm(),
          store.i18n.ok(), store.i18n.cancel(), true);
        if (!confirmed) return;
        const changed = await store.invitationService.setLocked(invitations, isLocked, store.currentUser());
        if (changed > 0) {
          await showToast(store.toastController, isLocked ? store.i18n.invitation_lock_conf() : store.i18n.invitation_unlock_conf());
        }
      },

      /**
       * Post `text` as a comment on the event. The comment trigger (functions/calendar/activity.ts)
       * then notifies everyone on the event by their chosen channels — this replaced the
       * «Teilnehmende benachrichtigen» broadcast (spec 1.73 §1).
       */
      async postComment(calevent: CalEventModel, text: string): Promise<void> {
        const user = store.currentUser();
        if (!user?.personKey || !calevent.okey || !text.trim()) return;
        const comment = createComment(user.personKey, getFullName(user.firstName, user.lastName),
          text.trim(), `${CalEventModelName}.${calevent.okey}`, store.tenantId());
        await store.firestoreService.saveComment(comment);
      },

      /******************************* other *************************************** */
      /** Opens the 'Kalender & Einladungen' explainer (info icon in the list header). */
      async showInfo(): Promise<void> {
        await showCalEventInfo(store.modalController, store.appStore.appConfig().appName);
      },

      /**
       * Admin-only data check from the calendar context menu: events on the same slot, and series whose
       * stored documents no longer match their recurrence rule. A report, never a fix: which of two
       * colliding events is the real one depends on where the attendance sits, and no rule can decide that.
       */
      async checkDuplicates(): Promise<void> {
        if (!hasRole('admin', store.appStore.currentUser())) return;
        // strict read: getDataOnce turns a failed read into [], which reads as «nothing found»
        let events: CalEventModel[];
        try {
          events = await store.appStore.firestoreService.getDataOnceStrict<CalEventModel>(
            CalEventCollection, getSystemQuery(store.appStore.tenantId()), 'startDate', 'asc');
        } catch {
          await showToast(store.toastController, store.i18n.check_duplicates_read_error());
          return;
        }
        const findings = duplicateEventFindings(events, {
          slot: store.i18n.check_duplicates_slot(),
          single: store.i18n.check_duplicates_single(),
          countMismatch: store.i18n.check_duplicates_count(),
          staleIndex: store.i18n.check_duplicates_stale(),
        });
        await openReport(store.modalController, {
          title: store.i18n.check_duplicates_title(),
          kind: 'report',
          explanation: store.i18n.check_duplicates_explanation(),
          findings,
          ranAt: new Date(),
        });
      },

      async export(type: string): Promise<void> {
        console.log(`CalEventStore.export(${type}) is not yet implemented.`);
      },

      async showAlbum(albumUrl: string): Promise<void> {
        if (albumUrl.length > 0) {
          await navigateByUrl(store.router, albumUrl)
        } 
      },

      getTitleLabel(readOnly: boolean, key?: string): string {
        if (readOnly) {
          return store.i18n.view();
        }
        if (key && key.length > 0) {
          return store.i18n.update();
        } else {
          return store.i18n.create();
        }
      },
    }
  })
);
