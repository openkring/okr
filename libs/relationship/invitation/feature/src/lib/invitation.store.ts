import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { AvatarInfo, CalEventModel, CategoryListModel, InvitationCollection, InvitationModel } from '@okr/shared-models';
import { chipMatches, DateFormat, extractSecondPartOfOptionalTupel, getTodayStr, hasRole, isPastDate, nameMatches } from '@okr/shared-util-core';
import { confirm, notify, resourceParams } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';

import { InvitationService } from '@okr/relationship-invitation-data-access';
import { GrantorAttendanceService, MandateStore } from '@okr/relationship-mandate-feature';
import { getInvitationIndex, isInvitation, sortInvitees, INVITATION_I18N_KEYS, InvitationI18n } from '@okr/relationship-invitation-util';

export type { InvitationI18n };

export type InvitationState = {
  showOnlyCurrent: boolean;  // whether to show only current memberships or all memberships that ever existed
  caleventKey: string;
  inviteeKey: string;
  all: boolean;             // every invitation of the tenant; false and no keys = nothing to load yet

  // filters
  searchTerm: string;
  selectedTag: string;
  selectedState: string;
};

export const initialInvitationState: InvitationState = {
  showOnlyCurrent: true,
  caleventKey: '',
  inviteeKey: '',
  all: false,

  // filters
  searchTerm: '',
  selectedTag: '',
  selectedState: 'all',
};

export const InvitationStore = signalStore(
  withState(initialInvitationState),
  withProps(() => ({
    invitationService: inject(InvitationService),
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    modelSelectService: inject(ModelSelectService),
    alertController: inject(AlertController),
    i18nService: inject(I18nService),
    grantorAttendance: inject(GrantorAttendanceService),
    mandateStore: inject(MandateStore),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(INVITATION_I18N_KEYS),
    /** the persons whose invitations I may answer today under a family Vollmacht (spec 1.180 §5.2) */
    grantorKeys: store.mandateStore.grantorKeysFor('invitation.answer'),
  })),
  withProps((store) => ({
    invitationsResource: rxResource({
      params: resourceParams(() => ({
        caleventKey: store.caleventKey(),
        inviteeKeys: store.inviteeKey() ? [store.inviteeKey()] : [],
        all: store.all(),
      })),
      stream: ({ params }) => store.invitationService.listOfScope(params),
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

  withComputed((state) => {
    return {
      // all invitations, either only the current ones or all that ever existed (based on showOnlyCurrent)
      allInvitations: computed(() => state.showOnlyCurrent() ? 
        state.invitations().filter(inv => !isPastDate(inv.date)) : 
        state.invitations()),
      invitationsCount: computed(() => state.invitations().length), 

      // for accordion: all invitees of a calevent, answered first (oldest response first)
      invitees: computed(() => {
        if (!state.caleventKey()) return [];
        return sortInvitees(state.invitations().filter((invitation: InvitationModel) =>
          invitation.caleventKey === state.caleventKey()));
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
          // 'my' scope: only invitations addressed to me (invitee), never the ones I sent — plus the current ones of
          // the persons whose invitations I may answer under a Vollmacht, mixed in by date
          (!state.inviteeKey() || invitation.inviteeKey === state.inviteeKey() ||
            (state.grantorKeys().includes(invitation.inviteeKey) && !isPastDate(invitation.date))) &&
          nameMatches(invitation.index, state.searchTerm()) &&
          nameMatches(invitation.state, state.selectedState()) &&
          chipMatches(invitation.tags, state.selectedTag()))
      ),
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

      setScope(scope: 'all' | { caleventKey: string } | { inviteeKey: string }, showOnlyCurrent = true) {
        // 2.109: every invitation of the tenant is the event admin's (route `invitation/all` is guarded); refused here
        // too, so the store never loads the whole list for anyone else — an empty scope loads nothing.
        const user = store.appStore.currentUser();
        const mayListAll = hasRole('privileged', user) || hasRole('eventAdmin', user);
        patchState(store, { caleventKey: '', inviteeKey: '', all: scope === 'all' && mayListAll, ...(scope === 'all' ? {} : scope), showOnlyCurrent });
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
      // add an invitation of a person to a calevent
      async invitePerson(calevent: CalEventModel, readOnly = false): Promise<string | undefined> {
        const avatar = await store.modelSelectService.selectPersonAvatar('', '');
        if (avatar && !readOnly) {
          const inv = new InvitationModel(store.tenantId());
          inv.inviteeKey = extractSecondPartOfOptionalTupel(avatar.key);
          inv.inviteeFirstName = avatar.name1;
          inv.inviteeLastName = avatar.name2;
          inv.inviterKey = store.currentUser()?.personKey || '';
          inv.inviterFirstName = store.currentUser()?.firstName || '';
          inv.inviterLastName = store.currentUser()?.lastName || '';
          inv.caleventKey = calevent.okey;
          inv.name = calevent.name;
          inv.date = calevent.startDate;
          inv.sentAt = getTodayStr(DateFormat.StoreDateTime);
          inv.index = getInvitationIndex(inv);
          return await store.firestoreService.createModel<InvitationModel>(InvitationCollection, inv, store.i18n.invite_conf(), store.i18n.invite_error(), store.currentUser());
        }

      },
      /**
       * Show a modal to edit, view (readOnly = true) or create a invitation relationship.
       * @param invitation the invitation relationship to edit
       * @param readOnly 
       */
      async edit(invitation?: InvitationModel, readOnly = true): Promise<void> {
        const { InvitationEditModal } = await import('./invitation-edit.modal');
        const modal = await store.modalController.create({
          component: InvitationEditModal,
          componentProps: {
            invitation,
            currentUser: store.currentUser(),
            tagModel: 'invitation',
            locale: this.getLocale(),
            readOnly
          }
        });
        modal.present();
        const { data, role } = await modal.onDidDismiss();
        if (role === 'confirm' && data && !readOnly) {
          if (isInvitation(data, store.tenantId())) {
            if (!data.okey) {
              await store.invitationService.create(data, store.currentUser());
            } else if (invitation && data.state !== invitation.state) {
              await this.saveChangedAnswer(data, invitation.state);
            } else {
              await store.invitationService.update(data, store.currentUser());
            }
          }
        }
        this.reload();
      },

      /**
       * An admin changed the state in the edit form: that is an answer, so it takes the same way as
       * every other one. A plain update would leave `calevent.attendees`, the only place an answer is
       * read from, on the old value. Locked: the state stays and the other changes are saved.
       */
      async saveChangedAnswer(invitation: InvitationModel, previousState: InvitationModel['state']): Promise<void> {
        if (invitation.isLocked) {
          await notify(store.alertController, store.i18n.locked_title(), store.i18n.locked_hint(), store.i18n.ok());
          await store.invitationService.update({ ...invitation, state: previousState }, store.currentUser());
          return;
        }
        await store.invitationService.respond(invitation, invitation.state, store.currentUser());
      },

      async delete(invitation: InvitationModel, readOnly = true): Promise<void> {
        if (readOnly) return;
        const result = await confirm(store.alertController, store.i18n.delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (result === true) {
          await store.invitationService.delete(invitation);
          this.reload();
        }
      },

      /**
       * Answer an invitation. `respond` stamps respondedAt and appends the answer as a comment;
       * a locked invitation is refused and the user is told why instead of silently doing nothing.
       * @returns true when the answer was written
       */
      async changeState(invitation: InvitationModel, newState: 'pending' | 'accepted' | 'declined'): Promise<boolean> {
        if (invitation.isLocked) {
          await notify(store.alertController, store.i18n.locked_title(), store.i18n.locked_hint(), store.i18n.ok());
          return false;
        }
        if (!await this.isAnswerable(invitation)) return false;   // the event was cancelled, locked or is over
        const answered = await store.invitationService.respond(invitation, newState, store.currentUser());
        this.reload();
        return answered;
      },

      /** Whether `invitation` is addressed to a person whose invitations I may answer under a Vollmacht. */
      isGrantorInvitation(invitation: InvitationModel): boolean {
        return store.grantorKeys().includes(invitation.inviteeKey);
      },

      /**
       * Answer a grantor's invitation in my name: the checks, the Vollmacht re-read, the answer and the notice to the
       * grantor live in `GrantorAttendanceService`, shared with the invitations section.
       * @returns true when the answer was written
       */
      async answerFor(invitation: InvitationModel, newState: 'accepted' | 'declined'): Promise<boolean> {
        const answered = await store.grantorAttendance.answerInvitationFor(invitation, newState);
        this.reload();
        return answered;
      },

      async isAnswerable(invitation: InvitationModel): Promise<boolean> {
        return store.invitationService.isAnswerable(invitation);
      },

      async export(type: string): Promise<void> {
        console.log(`InvitationStore.export(${type}) is not yet implemented.`);
      },

      async selectPerson(): Promise<AvatarInfo | undefined> {
        return await store.modelSelectService.selectPersonAvatar('','');
      },

     getTitleLabel(readOnly: boolean, key?: string): string {
        if (readOnly) {
          return store.i18n.view();
        }
        if (key && key.length > 0) {
          return store.i18n.update();
        } else {
          return store.i18n.invite();
        }
      }
    }
  })
);
