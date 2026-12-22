import { computed, inject, linkedSignal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { combineLatest, firstValueFrom, map, of } from 'rxjs';
import { AlertController, ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { CalEventModel, CategoryListModel, InvitationModel } from '@okr/shared-models';
import { chipMatches, countableInvitationsOf, DateFormat, getTodayStr, isAfterDate, nameMatches, candidateInvitationsOf } from '@okr/shared-util-core';
import { notify, resourceParams } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';

import { CalEventService } from '@okr/calendar-calevent-data-access';
import { CalEventViewModal, OnlineMeetingLauncher } from '@okr/calendar-calevent-feature';
import { SECTION_I18N_KEYS } from '@okr/cms-section-util';
import { InvitationService } from '@okr/relationship-invitation-data-access';
import { GrantorAttendanceService, MandateStore } from '@okr/relationship-mandate-feature';


export type InvitationSectionState = {
  showOnlyCurrent: boolean;  // whether to show only current memberships or all memberships that ever existed
  caleventKey: string;
  inviteeKey: string;
  all: boolean;             // every invitation of the tenant; false and no keys = nothing to load yet

  // config
  maxItems: number | undefined; // max items to show, undefined means all
  showPastItems: boolean; // whether to show past items
  showUpcomingItems: boolean; // whether to show upcoming items

  // filters
  searchTerm: string;
  selectedTag: string;
  selectedState: string;
};

export const initialInvitationState: InvitationSectionState = {
  showOnlyCurrent: true,
  caleventKey: '',
  inviteeKey: '',
  all: false,

  // config
  maxItems: undefined,
  showPastItems: false,
  showUpcomingItems: true,

  // filters
  searchTerm: '',
  selectedTag: '',
  selectedState: 'all',
};

/** Own invitations plus a grantor's (Vollmacht), mixed in by date; a stable sort, so same-day rows keep their order. */
function mergeByDate(own: InvitationModel[], forGrantors: InvitationModel[]): InvitationModel[] {
  return [...own, ...forGrantors].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
}

export const InvitationSectionStore = signalStore(
  withState(initialInvitationState),
  withProps(() => ({
    invitationService: inject(InvitationService),
    calEventService: inject(CalEventService),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    onlineMeetingLauncher: inject(OnlineMeetingLauncher),
    modelSelectService: inject(ModelSelectService),
    alertController: inject(AlertController),
    i18n: inject(I18nService).translateAll(SECTION_I18N_KEYS),
    grantorAttendance: inject(GrantorAttendanceService),
    mandateStore: inject(MandateStore),
  })),
  withProps((store) => ({
    /** the persons whose invitations I may answer today under a family Vollmacht (spec 1.180 §5.2) */
    grantorKeys: store.mandateStore.grantorKeysFor('invitation.answer'),
  })),
  withProps((store) => ({
    invitationsResource: rxResource({
      // gate on currentUser: the invitations collection requires an authenticated tenant user (tenantRead).
      // Firing before auth is restored (notably mobile Safari) yields "Missing or insufficient permissions".
      params: resourceParams(() => ({
        isSignedIn: !!store.appStore.currentUser(),
        caleventKey: store.caleventKey(),
        inviteeKeys: store.inviteeKey() ? [store.inviteeKey()] : [],
        all: store.all(),
      })),
      stream: ({ params }) => params.isSignedIn ? store.invitationService.listOfScope(params) : of([] as InvitationModel[]),
    }),
    // The invitations of the persons whose invitations I may answer, next to my own list. A resource of its own:
    // the Vollmachten arrive later, and adding their keys to the query above would empty the own list meanwhile.
    grantorInvitationsResource: rxResource({
      params: resourceParams(() => ({
        inviteeKeys: store.inviteeKey() ? store.grantorKeys().filter(key => key !== store.inviteeKey()) : [],
      })),
      stream: ({ params }) => store.invitationService.listOfInvitees(params.inviteeKeys),
    }),
  })),

  withComputed((state) => ({
    /** everything loaded for the scope: one event's, mine (plus the grantors'), or all of the tenant */
    invitations: computed(() => [...(state.invitationsResource.value() ?? []), ...(state.grantorInvitationsResource.value() ?? [])]),
  })),
  withProps((store) => ({
    // The events behind the open invitations of `inviteeKey`, for countableInvitationsOf (scope
    // 'open'). Same reads as AppStore.openInvitationEventsResource (the doc listeners are shared by
    // FirestoreService), so card and badge see the same events. Missing/archived event -> null.
    openInvitationEventsResource: rxResource({
      params: resourceParams(() => {
        const invitations = store.invitations();
        const keys = [store.inviteeKey(), ...store.grantorKeys()]
          .flatMap(personKey => personKey ? candidateInvitationsOf(invitations, personKey) : [])
          .map(inv => inv.caleventKey)
          .filter((key): key is string => !!key);
        return { keys: [...new Set(keys)].sort() };
      }),
      stream: ({ params }) => {
        if (params.keys.length === 0) return of(new Map<string, CalEventModel | null>());
        return combineLatest(params.keys.map(key =>
          store.calEventService.read(key).pipe(map(event => [key, event ?? null] as const)))
        ).pipe(map(entries => new Map<string, CalEventModel | null>(entries)));
      }
    })
  })),

  withProps((store) => ({
    // The last resolved event map, held while the next one loads — same as AppStore.openInvitationEvents
    // (1.127 final review M2): no flicker of the open card when the keys change; a key missing from
    // the held map is still left out (never too many). A failed resource reads as empty.
    openInvitationEvents: linkedSignal<Map<string, CalEventModel | null> | undefined, Map<string, CalEventModel | null>>({
      source: () => {
        const events = store.openInvitationEventsResource;
        if (events.hasValue()) return events.value();
        return events.status() === 'error' ? new Map<string, CalEventModel | null>() : undefined;
      },
      computation: (next, previous) => next ?? previous?.value ?? new Map<string, CalEventModel | null>(),
    }),
  })),

  withComputed((state) => {
    return {
      // all invitations, either only the current ones or all that ever existed (based on showOnlyCurrent)
      allInvitations: computed(() => state.showOnlyCurrent() ? 
        state.invitations().filter(inv => isAfterDate(inv.date, getTodayStr(DateFormat.StoreDate))) : 
        state.invitations()),
      invitationsCount: computed(() => state.invitations().length), 

      // for accordion: all invitees of a calevent
      invitees: computed(() => {
        if (!state.caleventKey()) return [];
        return state.invitations().filter((invitation: InvitationModel) => 
          invitation.caleventKey === state.caleventKey());
      }),

      currentUser: computed(() => state.appStore.currentUser()),
      currentPerson: computed(() => state.appStore.currentPerson()),
      defaultResource : computed(() => state.appStore.defaultResource()),
      isLoading: computed(() => state.invitationsResource.isLoading()),
      tenantId: computed(() => state.appStore.tenantId()),
    };
  }),

  withComputed((state) => {
    return {
      filteredInvitations: computed(() => 
        state.allInvitations()?.filter((invitation: InvitationModel) => 
          nameMatches(invitation.index, state.searchTerm()) &&
          nameMatches(invitation.state, state.selectedState()) &&
          chipMatches(invitation.tags, state.selectedTag()))
      ),
      // mine, and those of the persons whose invitations I may answer under a Vollmacht, mixed in by date
      myInvitations: computed(() => {
        if (!state.inviteeKey()) return [];
        const own = state.allInvitations().filter((invitation: InvitationModel) =>
          invitation.inviteeKey === state.inviteeKey()) ?? [];
        const grantorKeys = state.grantorKeys();
        if (grantorKeys.length === 0) return own;   // no Vollmacht: the own list, in query order, as before
        const forGrantors = state.allInvitations().filter((invitation: InvitationModel) =>
          invitation.inviteeKey !== state.inviteeKey() && grantorKeys.includes(invitation.inviteeKey));
        return mergeByDate(own, forGrantors);
      }),
      // Scope 'open': the invitations the user can still answer. Derived from the raw resource
      // rather than allInvitations() on purpose — isOpenInvitation carries its own (inclusive of
      // today) date cut-off — and filtered with countableInvitationsOf, the same rule the
      // notification badge counts with and the push gate mirrors, so the user's OWN open
      // invitations on the card, the badge and the push cannot drift apart. While the events load,
      // the last resolved map is held; an invitation whose event is not in it is left out.
      // A grantee (Vollmacht, spec 1.180 §5.2) also sees the grantors' open invitations here, mixed in
      // by date; the AppStore badge counts only the own ones, so for a grantee card and badge differ
      // by exactly those rows.
      openInvitations: computed(() => {
        const invitations = state.invitations();
        const events = state.openInvitationEvents();
        const own = countableInvitationsOf(invitations, state.inviteeKey(), events);
        const grantorKeys = state.grantorKeys();
        if (grantorKeys.length === 0 || !state.inviteeKey()) return own;   // no Vollmacht: as before
        const forGrantors = grantorKeys
          .filter(personKey => personKey !== state.inviteeKey())
          .flatMap(personKey => countableInvitationsOf(invitations, personKey, events));
        return mergeByDate(own, forGrantors);
      }),
    }
  }),

  withMethods((store) => {
    return {
      reload(): void {
        store.invitationsResource.reload();
        store.grantorInvitationsResource.reload();
      },

      /******************************** setters (filter) ******************************************* */
      setShowOnlyCurrent(showOnlyCurrent: boolean) {
        patchState(store, { showOnlyCurrent });
      },

      setConfig(maxItems: number | undefined, showPastItems: boolean, showUpcomingItems: boolean) {
        patchState(store, { maxItems, showPastItems, showUpcomingItems });
      },

      setScope(scope: 'all' | { caleventKey: string } | { inviteeKey: string }, showOnlyCurrent = true) {
        patchState(store, { caleventKey: '', inviteeKey: '', all: scope === 'all', ...(scope === 'all' ? {} : scope), showOnlyCurrent });
      },

      // filters
      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      setSelectedState(selectedState: string) {
        patchState(store, { selectedState });
      },

      /******************************** getters ******************************************* */
      getTags(): string {
        return store.appStore.getTags('invitation');
      }, 

      getLocale(): string {
        return store.appStore.appConfig().locale;
      },

      /******************************** actions ******************************************* */
      /** Whether the invitation can still be answered: the one rule in `InvitationService`. */
      async isAnswerable(invitation: InvitationModel): Promise<boolean> {
        return store.invitationService.isAnswerable(invitation);
      },

      /** Whether `invitation` is addressed to a person whose invitations I may answer under a Vollmacht. */
      isGrantorInvitation(invitation: InvitationModel): boolean {
        return invitation.inviteeKey !== store.inviteeKey() && store.grantorKeys().includes(invitation.inviteeKey);
      },

      /** Answer a grantor's invitation in my name — checks, Vollmacht re-read and notice in GrantorAttendanceService. */
      async answerFor(invitation: InvitationModel, newState: 'accepted' | 'declined'): Promise<void> {
        await store.grantorAttendance.answerInvitationFor(invitation, newState);
        this.reload();
      },

      /** Opens the read-only view of the calevent the invitation belongs to. */
      async openCalevent(invitation: InvitationModel): Promise<void> {
        const calevent = await firstValueFrom(store.calEventService.read(invitation.caleventKey));
        if (!calevent) return;
        const modal = await store.modalController.create({
          component: CalEventViewModal,
          componentProps: {
            calevent,
            periodicities: store.appStore.getCategory('periodicity'),
            locale: store.appStore.appConfig().locale
          }
        });
        await modal.present();
        const { role } = await modal.onDidDismiss();
        this.reload();   // the user may have answered the invitation inside the calevent view
        if (role === 'onlineMeeting') await store.onlineMeetingLauncher.join(calevent.okey);
      },

      /**
       * Answer an invitation from the invitations widget. `respond` stamps respondedAt and writes
       * the answer comment; a locked invitation is refused and the user is told why.
       */
      async changeState(invitation: InvitationModel, newState: 'pending' | 'accepted' | 'declined'): Promise<void> {
        if (invitation.isLocked) {
          await notify(store.alertController, store.i18n.invitation_locked_title(), store.i18n.invitation_locked_hint(), store.i18n.ok());
          return;
        }
        if (!await this.isAnswerable(invitation)) return;   // the event was cancelled, locked or is over
        await store.invitationService.respond(invitation, newState, store.currentUser());
        this.reload();
      },
    }
  })
);
