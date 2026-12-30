import { computed, inject, Injectable, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Router } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { doc } from 'firebase/firestore';

import { ExportFormats, memberTypeMatches, yearMatches } from '@okr/shared-categories';
import { FirestoreService, ChatStatusService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService, PersonSelectModal, PersonSelectResult } from '@okr/shared-feature';
import { AddressCollection, AddressModel, CategoryListModel, ExportFormat, GroupCollection, GroupModel, GroupModelName, MembershipCollection, MembershipModel, OrgModel, OrgModelName, OwnershipCollection, OwnershipModel, PersonModel, PersonModelName } from '@okr/shared-models';
import { groupNewsletterKey, chipMatches, convertDateFormatToString, pickCurrentFavoritePostal, DateFormat, debugListLoaded, fill, generateRandomString, getAvatarInfo, getBirthYear, getCatAbbreviation, getDataRow, getFullName, getStartOfYear, getSystemQuery, getTodayStr, hasRole, isAfterOrEqualDate, isChatOnlyMembership, isMembership, isOngoing, isPerson, nameMatches, warn, chatBlockedAlertMessage, isChatBlockedError, ReportFinding } from '@okr/shared-util-core';
import { confirm, copyToClipboardWithConfirmation, exportCsv, getCcEmailAddresses, getMainEmailAddresses, lazyService, navigateByUrl, showToast, notify } from '@okr/shared-util-angular';
import { END_FUTURE_DATE_STR } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';
import { EmailAddressesModal, openReport, selectDate } from '@okr/shared-ui';
import { type ComposedEmail, openBulkEmailFlow, toVersandRecipients } from '@okr/content-pdf-template-feature';

import { OwnershipService } from '@okr/relationship-ownership-data-access';
import { NewsletterSubscriptionService } from '@okr/relationship-newsletter-data-access';
import { isActiveSubscription } from '@okr/relationship-newsletter-util';
import { FeatureStore } from '@okr/tenant-feature';
import { MembershipService } from '@okr/relationship-membership-data-access';
import { newsletterQuestionFor, type MembershipNewsletterEvent, convertFormToNewPerson, convertMemberAndOrgToMembership, convertNewMemberFormToEmailAddress, convertNewMemberFormToMembership, convertNewMemberFormToPhoneAddress, convertNewMemberFormToPostalAddress, convertNewMemberFormToWebAddress, convertToAddressDataRow, convertToClubdeskImportRow, categoryChangeFindings, convertToSrvDataRow, exitYears, getGroupsOfMember, oldJuniorFindings, getRelLogEntry, hasMembershipEnded, hasMembershipStarted, matchCategoryItem, noTeamFindings, teamGroupKeys, vaultDatesByPerson, getSortOrderChanges, sortMembersBySortOrder, MemberContact, MemberNewFormModel, MEMBERSHIP_I18N_KEYS } from '@okr/relationship-membership-util';
import { AddressService } from '@okr/subject-address-data-access';
import { PersonService } from '@okr/subject-person-data-access';
import { PERSON_EDIT_MODAL } from '@okr/subject-person-ui';
import { browseUrl, canWritePostal } from '@okr/subject-address-util';
import type { MemberInvoiceService } from '@okr/finance-invoice-feature';
import { VcardExportService, VcardExportTarget } from '@okr/vcard-feature';

import { MemberNewModal } from './member-new.modal';

import { MembershipEditModal } from './membership-edit.modal';
import { ActivityService } from '@okr/activity-data-access';
import { activeFirebaseApp } from '@okr/shared-config';
import type { MembershipExportKind } from './membership-export.modal';
import { VideoCallLauncherService } from '@okr/video-feature';

export type MembershipState = {
  orgId: string;  // the organization to which the memberships belong (can be org or group)
  orgType: 'org' | 'group';
  listId: string;  // the current list view (active, exits, etc.) - used to detect view changes and reset filters
  showOnlyCurrent: boolean;  // whether to show only current memberships or all memberships that ever existed
  version: number; // used to trigger reload of resources when it changes (e.g. after adding/editing a membership) to avoid calling reload() directly from the modal which would cause issues with the modal closing before the reload is finished

  // for accordion-like display of memberships of a given member
  member: PersonModel | OrgModel | GroupModel | undefined;
  modelType: 'person' | 'org' | 'group' | undefined;

  // filters
  searchTerm: string;
  selectedTag: string;
  selectedMembershipCategory: string;
  selectedYear: number;
  selectedGender: string;
  selectedOrgType: string;
  yearField: 'dateOfEntry' | 'dateOfExit';
};

/** A function, so the year is read when the store is created: the app may stay open over New Year. */
const initialState = (): MembershipState => ({
  orgId: '',
  orgType: 'org',
  listId: '',
  showOnlyCurrent: true,
  version: 0,

  member: undefined,
  modelType: undefined,

  searchTerm: '',
  selectedTag: '',
  selectedMembershipCategory: 'all',
  selectedYear: parseInt(getTodayStr(DateFormat.Year)),
  selectedGender: 'all',
  selectedOrgType: 'all',
  yearField: 'dateOfEntry',
});

export const _MembershipStore = signalStore(
  withState(initialState),
  withProps(() => ({
    membershipService: inject(MembershipService),
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    modelSelectService: inject(ModelSelectService),
    // Lazy: the invoice feature barrel carries the whole native-invoicing UI (list, accordion,
    // aging, categories, cost centers) — a static import here put ~100 KB raw of it into every
    // tenant's eager dashboard bundle and broke the release budget (v7.39.0).
    memberInvoiceService: lazyService<MemberInvoiceService>(inject(Injector), () =>
      import('@okr/finance-invoice-feature').then(m => m.MemberInvoiceService)),
    toastController: inject(ToastController),
    alertController: inject(AlertController),
    chatStatus: inject(ChatStatusService),
    router: inject(Router),
    personService: inject(PersonService),
    addressService: inject(AddressService),
    ownershipService: inject(OwnershipService),
    newsletterService: inject(NewsletterSubscriptionService),
    featureStore: inject(FeatureStore),
    // Lazy: a static import here would drag matrix-js-sdk before the LCP (spec 1.49, F1).
    matrixService: lazyService(inject(Injector), () =>
      import('@okr/chat-data-access').then(m => m.MatrixChatService)),
    // Created on the first call only. The import is static: the video-feature barrel is in every start
    // bundle anyway (person-actions, matrix-chat), so an import() loaded nothing lazily (check-lazy-imports).
    videoCallLauncher: lazyService(inject(Injector), async () => VideoCallLauncherService),
    activityService: inject(ActivityService),
    vcardExportService: inject(VcardExportService),
    personEditModal: inject(PERSON_EDIT_MODAL, { optional: true }),
    i18nService: inject(I18nService),
    // Tiered vault read (spec 1.19 Phase 4, D-P4-1): full dob for exports comes from the
    // getAddressView callable (memberAdmin tier), never from the person doc.
    getAddressViewFn: httpsCallable<{ parentKeys: string[] }, { views: Record<string, AddressModel[]> }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'),
      'getAddressView'
    ),
    // a group admin's mail to the members: `mailJobs` stays closed to them, see group-mail.ts
    sendGroupEmailFn: httpsCallable<object, { recipients: number }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'),
      'sendGroupEmail'
    )
  })),

  withProps((store) => ({
    i18n: store.i18nService.translateAll(MEMBERSHIP_I18N_KEYS),

    // all memberships of this tenant
    allMembershipsResource: rxResource({  
      params: () => ({
        currentUser: store.appStore.currentUser(),
        version: store.version()
      }),
      stream: ({params}) => {
        // Gate on an authenticated user: memberships is a protected collection. Without this,
        // a logout while a membership view is still mounted reloads the resource with no user
        // and queries memberships → permission-denied. (Matches MemberFeesStore.)
        if (!params.currentUser) return of([]);
        return store.firestoreService.searchData<MembershipModel>(MembershipCollection, getSystemQuery(store.appStore.tenantId()), 'memberName2', 'asc').pipe(
          debugListLoaded('MembershipStore.allMemberships', params.currentUser)
        );
      },
    }),
      // Loads all ownerships for a given member (if it is a person)
    ownershipsOfMemberResource: rxResource({
      params: () => ({
        member: store.member(),
        modelType: store.modelType()
      }),
      stream: ({params}) => {
        if (!params.member || !params.modelType || params.modelType !== 'person') return of([]);

        // Query ownerships where ownerKey == memberKey and ownerModelType == 'person'
        return store.firestoreService.searchData<OwnershipModel>(
          OwnershipCollection,
          [
            { key: 'ownerKey', operator: '==', value: params.member.okey },
            { key: 'ownerModelType', operator: '==', value: 'person' },
            { key: 'state', operator: '==', value: 'active' },
            { key: 'tenants', operator: 'array-contains', value: store.appStore.tenantId() }
          ],
          'resourceName',
          'asc'
        );
      },
    }),
  })),

  withComputed((state) => {
    return {
      // all memberships, either only the current ones or all that ever existed (based on showOnlyCurrent)
      allMemberships: computed(() => state.showOnlyCurrent() ? 
        state.allMembershipsResource.value()?.filter(m => !hasMembershipEnded(m)) ?? [] : 
        state.allMembershipsResource.value()?.filter(m => m.relIsLast === true) ?? []),
      defaultMcat: computed(() => state.appStore.tryGetCategory('mcat')),
      ownershipsOfMember: computed(() => state.ownershipsOfMemberResource.value() ?? []),
    };
  }),

  withComputed((state) => {
    return {
      // members of a given org or group (if orgId is set), otherwise []
      // while only the current ones are shown, a membership counts from its entry date: a planned category change
      // would otherwise list the person twice (old and new membership)
      // a group's members in their manual order (sortOrder, set by dragging the group's member list); orgs by name
      members: computed(() => { 
        const today = getTodayStr(DateFormat.StoreDate);
        const members = state.allMemberships()?.filter((membership: MembershipModel) => 
          membership.orgKey === state.orgId() &&
          membership.orgModelType === state.orgType() &&
          (!state.showOnlyCurrent() || hasMembershipStarted(membership, today))
        ) ?? [];
        return state.orgType() === 'group' ? sortMembersBySortOrder(members) : members;
      }),

      // memberships of the current member — without ad-hoc chats and pinboards (spec 1.95), they are chat rooms, not memberships
      memberships: computed(() => {
        if (!state.member() || !state.modelType) return [];
        const getGroup = (key: string) => state.appStore.getGroup(key);
        return state.allMemberships()?.filter((membership: MembershipModel) => 
          membership.memberKey === state.member()?.okey && 
          membership.memberModelType === state.modelType() &&
          !isChatOnlyMembership(membership, getGroup)) ?? []
      }),

      org: computed(() => state.orgType() === 'org' ? state.appStore.getOrg(state.orgId()) : undefined),
      group: computed(() => state.orgType() === 'group' ? state.appStore.getGroup(state.orgId()) : undefined),
      currentUser: computed(() => state.appStore.currentUser()),
      genders: computed(() => state.appStore.getCategory('gender')),
      privacySettings: computed(() => state.appStore.privacySettings()),
      orgTypes: computed(() => state.appStore.getCategory('org_type')),
      tenantId: computed(() => state.appStore.tenantId()),
    };   
  }),

  withComputed((state) => {
    return {
      orgName: computed(() => state.org()?.name ?? ''),
      groupsOfMember: computed(() => getGroupsOfMember(state.memberships(), state.member()?.okey) ?? []),

      membershipCategoryKey: computed(() => {
        if (state.orgType() === 'group') return undefined;
        const org = state.org() as OrgModel | undefined;
        return org?.membershipCategoryKey ?? 'mcat';
      }),

      personMembers: computed(() => state.members().filter((membership: MembershipModel) =>
        membership.memberModelType === 'person') ?? []),

      orgMembers: computed(() => state.members().filter((membership: MembershipModel) =>
        membership.memberModelType === 'org') ?? []),

      // from allMemberships: an application stays visible even when its entry date is still to come
      appliedMembers: computed(() => state.allMemberships()?.filter((membership: MembershipModel) => 
        membership.orgKey === state.orgId() &&
        membership.orgModelType === state.orgType() &&
        membership.memberModelType === 'person' && membership.state === "applied") ?? []),

      activeMembers: computed(() => state.members()?.filter((membership: MembershipModel) => 
        membership.memberModelType === 'person' && membership.state === "active") ?? []),

      passiveMembers: computed(() => state.members()?.filter((membership: MembershipModel) => 
        membership.memberModelType === 'person' && membership.state === "passive") ?? []),

      cancelledMembers: computed(() => state.allMembershipsResource.value()?.filter((membership: MembershipModel) => 
        membership.orgKey === state.orgId() && 
        membership.memberModelType === 'person' &&
        membership.relIsLast === true &&
        isAfterOrEqualDate(getTodayStr(DateFormat.StoreDate), membership.dateOfExit) &&
        membership.state === "cancelled") ?? []),

      deceasedMembers: computed(() => state.allMembershipsResource.value()?.filter((membership: MembershipModel) => 
        membership.orgKey === state.orgId() && 
        membership.memberModelType === 'person' &&
        membership.memberIsDeceased === true) ?? []),

      entries: computed(() => state.allMembershipsResource.value()?.filter((membership: MembershipModel) =>
        membership.orgKey === state.orgId() && 
        membership.memberModelType === 'person' &&
        membership.order === 1 && 
        isAfterOrEqualDate(state.selectedYear() + '1231', membership.dateOfEntry)) ?? []),

      exits: computed(() => state.allMembershipsResource.value()?.filter((membership: MembershipModel) =>
        membership.orgKey === state.orgId() &&
        membership.memberModelType === 'person' &&
        membership.relIsLast === true && 
        isAfterOrEqualDate(state.selectedYear() + '1231', membership.dateOfExit)) ?? []),
    };
  }),

  withComputed((state) => {
    return {
      // Resilient lookup: returns undefined while the categories resource is still
      // loading (or if the configured category is missing) instead of crashing via
      // AppStore.getCategory's die(). Consumers in the template guard on isLoading();
      // action methods only run once data is loaded.
      membershipCategory: computed<CategoryListModel | undefined>(() => {
        const key = state.membershipCategoryKey();
        return state.appStore.tryGetCategory(key) ?? state.defaultMcat();
      }),
      groupsCount: computed(() => state.groupsOfMember().length),
      defaultOrg: computed(() => state.org()),
      currentPerson : computed(() => state.appStore.currentPerson()),
      
      isLoading: computed(() =>
        state.allMembershipsResource.isLoading() ||
        state.appStore.orgsResource.isLoading() ||
        state.appStore.categoriesResource.isLoading()
      ),

      // person members; also the list «Mitgliedschaften» (groups and orgs that are members are not counted there)
      personsCount: computed(() => state.personMembers().length), 
      filteredPersons: computed(() => {
        return state.personMembers()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          nameMatches(membership.category, state.selectedMembershipCategory()) &&
          nameMatches(membership.memberType, state.selectedGender(), true) &&
          chipMatches(membership.tags, state.selectedTag()))
      }
      ),

      // all orgs
      orgsCount: computed(() => state.orgMembers().length), 
      filteredOrgs: computed(() => 
        state.orgMembers()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          memberTypeMatches(membership, state.selectedOrgType()) &&
          chipMatches(membership.tags, state.selectedTag()))
      ),

      // applied memberships
      appliedCount: computed(() => state.appliedMembers().length), 
      filteredApplied: computed(() => 
        state.appliedMembers()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          memberTypeMatches(membership, state.selectedGender()) &&
          chipMatches(membership.tags, state.selectedTag()))
      ),
      
      // active memberships
      activeCount: computed(() => state.activeMembers().length), 
      filteredActive: computed(() => 
        state.activeMembers()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          nameMatches(membership.category, state.selectedMembershipCategory()) &&
          memberTypeMatches(membership, state.selectedGender()) &&
          chipMatches(membership.tags, state.selectedTag()))
      ),
      
      // passive memberships
      passiveCount: computed(() => state.passiveMembers().length), 
      filteredPassive: computed(() => 
        state.passiveMembers()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          memberTypeMatches(membership, state.selectedGender()) &&
          chipMatches(membership.tags, state.selectedTag()))
      ),
      
      // cancelled memberships
      cancelledCount: computed(() => state.cancelledMembers().length), 
      filteredCancelled: computed(() => 
        state.cancelledMembers()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          nameMatches(membership.category, state.selectedMembershipCategory()) &&
          memberTypeMatches(membership, state.selectedGender()) &&
          chipMatches(membership.tags, state.selectedTag()))
      ),

      // deceased members
      deceasedCount: computed(() => state.deceasedMembers().length), 
      // the year filter runs on memberDeathYear (YYYY): the full date is vault-only
      // (spec 1.19 'dod' channel), the year is the degraded-precision replica.
      filteredDeceased: computed(() =>
        state.deceasedMembers()?.filter((membership: MembershipModel) =>
          nameMatches(membership.index, state.searchTerm()) &&
          yearMatches(membership.memberDeathYear, state.selectedYear()) &&
          chipMatches(membership.tags, state.selectedTag()))
      ),

      // entries
      entriesCount: computed(() => state.entries().length), 
      filteredEntries: computed(() => 
        state.entries()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          yearMatches(membership.dateOfEntry, state.selectedYear()) &&
          chipMatches(membership.tags, state.selectedTag()))
      ),

      // entries
      exitsCount: computed(() => state.exits().length), 
      filteredExits: computed(() => 
        state.exits()?.filter((membership: MembershipModel) => 
          nameMatches(membership.index, state.searchTerm()) &&
          yearMatches(membership.dateOfExit, state.selectedYear()) &&
          chipMatches(membership.tags, state.selectedTag()))
      )
    }
  }),

  withMethods((store) => {

    return {
      refreshData() {
        patchState(store, { version: store.version() + 1 });
      },

      /******************************** setters (filter) ******************************************* */
      setOrgId(orgId?: string, orgType: 'org' | 'group' = 'org') {
        if (!orgId) {
          const group = store.appStore.defaultGroup();
          orgId = group?.okey ?? store.appStore.defaultOrg()?.okey;
          orgType = group ? 'group' : 'org';
        }
        // Only reset filters if orgId actually changed
        if (store.orgId() !== orgId) {
          patchState(store, { 
            orgId,
            orgType,
            searchTerm: '',
            selectedTag: '',
            selectedMembershipCategory: 'all',
            selectedGender: 'all',
            selectedOrgType: 'all'
          });
        }
      },

      setListId(listId: string) {
        patchState(store, { listId });
      },

      resetFilters() {
        patchState(store, {
          searchTerm: '',
          selectedTag: '',
          selectedMembershipCategory: 'all',
          selectedYear: parseInt(getTodayStr(DateFormat.Year)),
          selectedGender: 'all',
          selectedOrgType: 'all'
        });
      },

      setYearField(yearField: 'dateOfEntry' | 'dateOfExit') {
        patchState(store, { yearField });
      },
      
      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedMembershipCategory(selectedMembershipCategory: string) {
        patchState(store, { selectedMembershipCategory });
      },

      setSelectedYear(selectedYear: number) {
        patchState(store, { selectedYear });
      },

      setSelectedGender(selectedGender: string) {
        patchState(store, { selectedGender });
      },

      setSelectedOrgType(selectedOrgType: string) {
        patchState(store, { selectedOrgType });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      setMember(member: PersonModel | OrgModel | GroupModel, modelType: 'person' | 'org' | 'group'): void {
        patchState(store, { member, modelType });
      },

      setShowMode(showOnlyCurrent: boolean) {
        patchState(store, { showOnlyCurrent });
      },

      /******************************** getters ******************************************* */
      getTags(): string {
        return store.appStore.getTags('membership');
      },

      /** To be awaited before a one-time getEmail/getPhone (an ActionSheet, a call); templates need no call. */
      async loadContact(membership: MembershipModel): Promise<void> {
        await store.appStore.loadDirectory([`${membership.memberModelType ?? 'person'}.${membership.memberKey}`]);
      },

      // contact data from the address-directory projection (spec 1.19 Phase 4)
      getEmail(membership: MembershipModel): string | undefined {
        const parentKey = `${membership.memberModelType ?? 'person'}.${membership.memberKey}`;
        return store.appStore.getDirectoryEntry(parentKey)?.favEmail;
      },

      getPhone(membership: MembershipModel): string | undefined {
        const parentKey = `${membership.memberModelType ?? 'person'}.${membership.memberKey}`;
        return store.appStore.getDirectoryEntry(parentKey)?.favPhone;
      },


      /******************************** actions ******************************************* */
      /**
       * Show a modal to add a new membership. The current org from the membership store is used as default org;
       * a tenant without an org of its own (e.g. bka, bkg) has none, so the user picks the org first.
       * Initially, the modal proposes to add the current person as member to the default org.
       * @param readOnly whether the membership is added in readOnly mode (no editing possible)
       */
      async add(readOnly = true): Promise<void> {
        if (readOnly) { console.log('MembershipStore.add: readOnly mode.'); return; }
        const member = store.member() ?? store.appStore.currentPerson();
        if (!member) { console.log('MembershipStore.add: no member.'); return; }
        const memberModelType = store.member() ? store.modelType() ?? PersonModelName : PersonModelName;
        // a group takes persons only
        const group = memberModelType === PersonModelName ? store.group() : undefined;
        if (group) {
          await this.edit(convertMemberAndOrgToMembership(member, memberModelType, group, GroupModelName, store.tenantId()), readOnly, true);
          return;
        }
        const org = store.org() ?? store.appStore.defaultOrg() ?? await store.modelSelectService.selectOrg();
        if (!org) return;   // the user closed the org selection
        const membership = convertMemberAndOrgToMembership(member, memberModelType, org, OrgModelName, store.tenantId());
        await this.edit(membership, readOnly, true);
      },

      /**
       * Add a person to a given group as a member.
       * First shows a person select modal so the user can pick any person.
       * The group stays fix.
       * @param group
       * @param readOnly
       * @returns
       */
      async addMemberToGroup(group: GroupModel, readOnly = true): Promise<void> {
        if (readOnly) { console.log('MembershipStore.addMemberToGroup: readOnly mode.'); return; }
        const modal = await store.modalController.create({
          component: PersonSelectModal,
          cssClass: ['modal-narrow', 'modal-fixed-height'],
          componentProps: {
            selectedTag: '',
            currentUser: store.currentUser(),
          },
        });
        modal.present();
        const { data: result, role } = await modal.onWillDismiss<PersonSelectResult>();
        const data = result?.kind === 'predefined' ? result.person : undefined;
        if (role !== 'confirm') return;
        if (!isPerson(data, store.tenantId())) { console.log('MembershipStore.addMemberToGroup: no valid person selected.'); return; }
        const member = data as PersonModel;
        const memberAvatar = getAvatarInfo(member, 'person');
        const groupAvatar = getAvatarInfo(group, 'group');
        if (memberAvatar && groupAvatar && await store.membershipService.isMemberOf(memberAvatar, groupAvatar)) {
          await showToast(store.toastController, store.i18n.create_alreadyMember());
          return;
        }
        const membership = convertMemberAndOrgToMembership(member, PersonModelName, group, GroupModelName, store.tenantId());
        this.edit(membership, readOnly, true);
      },

      /**
       * Make an EXISTING person a member of a given org — the promotion step of an approved
       * application (roadmap A3): `ApplicationService.accept()` has already created the person
       * and its addresses, so only the membership document is missing. The category and the
       * rebate stay a human decision, hence the prefilled edit modal instead of a silent write.
       * Opening the user account and the follow-up rules are server-side (spec 1.35 / 4.60).
       * @param proposedCategory a category item name proposed by the application (spec 1.125 §13.1).
       * It only preselects the category, with a note, when the org's category list has an item of
       * that name; nothing is written before the memberAdmin saves, and cancelling leaves no membership.
       */
      async addExistingPersonToOrg(person: PersonModel, org: OrgModel, proposedCategory?: string): Promise<void> {
        const memberAvatar = getAvatarInfo(person, 'person');
        const orgAvatar = getAvatarInfo(org, 'org');
        if (memberAvatar && orgAvatar && await store.membershipService.isMemberOf(memberAvatar, orgAvatar)) {
          await showToast(store.toastController, store.i18n.create_alreadyMember());
          return;
        }
        const membership = convertMemberAndOrgToMembership(person, PersonModelName, org, OrgModelName, store.tenantId());
        let proposalNote = '';
        // the same list the edit modal offers for this org (its currentMcat)
        const categories = store.appStore.tryGetCategory(org.membershipCategoryKey ?? 'mcat') ?? store.membershipCategory();
        const proposed = matchCategoryItem(categories, proposedCategory);
        if (proposed) {
          membership.category = proposed;
          const categoryLabel = (await store.i18nService.createLabelResolver(categories))(proposed);
          proposalNote = fill(store.i18n.proposal_note(), { category: categoryLabel });
        }
        await this.edit(membership, false, true, proposalNote);
      },

      /**
       * The memberships of one org, read fresh and strictly (a failed read must not look like «nothing found»).
       * Own query per call: the report never depends on what the list or another report loaded before.
       * Unordered on purpose: equality on orgKey plus an orderBy on another field would need a composite index.
       */
      async readOrgMemberships(orgId: string): Promise<MembershipModel[] | undefined> {
        try {
          return await store.firestoreService.getDataOnceStrict<MembershipModel>(MembershipCollection,
            [...getSystemQuery(store.tenantId()), { key: 'orgKey', operator: '==', value: orgId }], 'none');
        } catch {
          await showToast(store.toastController, store.i18n.report_read_error());
          return undefined;
        }
      },

      /**
       * «Datumsanalyse» of the given org: the members by date of birth, death, entry or exit. The full dates of birth and
       * death exist only in the address vault, which its rule opens to privileged and memberAdmin; nothing is copied out of it.
       */
      async dateAnalysis(orgId: string): Promise<void> {
        if (!hasRole('memberAdmin', store.currentUser())) return;
        const readChannel = (channel: string) => store.firestoreService.getDataOnceStrict<AddressModel>(AddressCollection,
          [...getSystemQuery(store.tenantId()), { key: 'addressChannel', operator: '==', value: channel }], 'none');
        const memberships = await this.readOrgMemberships(orgId);
        if (!memberships) return;
        let birthDates: Map<string, string>;
        let deathDates: Map<string, string>;
        try {
          const [dob, dod] = await Promise.all([readChannel('dob'), readChannel('dod')]);
          birthDates = vaultDatesByPerson(dob, 'dob');
          deathDates = vaultDatesByPerson(dod, 'dod');
        } catch {
          await showToast(store.toastController, store.i18n.report_read_error());
          return;
        }
        const { MembershipDateAnalysisModal } = await import('./membership-date-analysis.modal');
        const modal = await store.modalController.create({
          component: MembershipDateAnalysisModal,
          cssClass: 'modal-fixed-height',
          componentProps: { i18n: store.i18n, orgKey: orgId, memberships, birthDates, deathDates },
        });
        await modal.present();
      },

      /** Report «Umzuteilende Jugendliche» of the given org: juniors over 18 or without a birth year, as of a date picked in the report (default 1 January). */
      async oldJuniors(orgId: string): Promise<void> {
        if (!hasRole('memberAdmin', store.currentUser())) return;
        const memberships = await this.readOrgMemberships(orgId);
        if (!memberships) return;
        await openReport(store.modalController, {
          title: store.i18n.old_juniors_title(),
          kind: 'report',
          explanation: store.i18n.old_juniors_explanation(),
          findings: [],
          refDate: {
            value: String(getStartOfYear()),
            i18n: {
              name: 'refDate',
              label: store.i18n.old_juniors_ref_date_label(),
              placeholder: store.i18n.old_juniors_ref_date_placeholder(),
              helper: store.i18n.old_juniors_ref_date_helper(),
            },
            findingsAt: (refDate) => oldJuniorFindings(memberships, orgId, refDate, getTodayStr(), {
              detail: store.i18n.old_juniors_detail(),
              nodob: store.i18n.old_juniors_nodob(),
            }),
          },
          ranAt: new Date(),
        });
      },

      /**
       * Report «Mitglieder ohne Team» of the given org (2.133): active members without a current membership in a
       * group tagged `team`. Reads every membership of the tenant, because the team memberships sit on the groups.
       */
      async noTeam(orgId: string): Promise<void> {
        if (!hasRole('memberAdmin', store.currentUser())) return;
        let memberships: MembershipModel[];
        try {
          memberships = await store.firestoreService.getDataOnceStrict<MembershipModel>(MembershipCollection,
            getSystemQuery(store.tenantId()), 'none');
        } catch {
          await showToast(store.toastController, store.i18n.report_read_error());
          return;
        }
        const teamKeys = teamGroupKeys(store.appStore.allGroups());
        await openReport(store.modalController, {
          title: store.i18n.no_team_title(),
          kind: 'report',
          explanation: teamKeys.size > 0 ? store.i18n.no_team_explanation() : store.i18n.no_team_none(),
          findings: noTeamFindings(memberships, orgId, teamKeys, getTodayStr(), { detail: store.i18n.no_team_detail() }),
          ranAt: new Date(),
        });
      },

      /** Report «Wechsel der Mitgliederkategorie» of the given org; asks for the year first. */
      async categoryChanges(orgId: string): Promise<void> {
        if (!hasRole('memberAdmin', store.currentUser())) return;
        const memberships = await this.readOrgMemberships(orgId);
        if (!memberships) return;
        const years = exitYears(memberships, orgId);
        let findings: ReportFinding[] = [];
        if (years.length > 0) {
          const alert = await store.alertController.create({
            header: store.i18n.category_changes_year_title(),
            message: store.i18n.category_changes_year_message(),
            inputs: years.map((y, i) => ({ type: 'radio' as const, label: y, value: y, checked: i === 0 })),
            buttons: [
              { text: store.i18n.cancel(), role: 'cancel' },
              { text: store.i18n.ok(), role: 'confirm' },
            ],
          });
          await alert.present();
          const { role, data } = await alert.onDidDismiss();
          if (role !== 'confirm') return;
          const year = typeof data?.values === 'string' ? data.values : years[0];
          findings = categoryChangeFindings(memberships, orgId, year, { detail: store.i18n.category_changes_detail() });
        }
        await openReport(store.modalController, {
          title: store.i18n.category_changes_title(),
          kind: 'report',
          explanation: store.i18n.category_changes_explanation(),
          findings,
          ranAt: new Date(),
        });
      },

      /**
       * Show a modal to create a new person and add it as member to the current org.
       * The current org from the membership store is used as default org in the person creation modal.
       */
      async addNewMember(): Promise<void> {
        const tenantId = store.tenantId();
        const modal = await store.modalController.create({
          component: MemberNewModal,
          componentProps: {
            currentUser: store.currentUser(),
            mcat: store.membershipCategory(),
            tagModel: 'membership',
            tenantId,
            genders: store.genders(),
            org: store.org(),
            // a group admin may create the person, but not write a postal row for it (spec 1.164 §6.5)
            canWritePostal: canWritePostal(store.currentUser(), '')
          }
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data) {
          const newMember = data as MemberNewFormModel;
          // Lightweight name-only duplicate warning (restored after checkIfExists was removed
          // from PersonService). Full cross-tenant duplicate detection lives in PersonStore.add().
          const searchFirst = (newMember.firstName ?? '').trim().toLowerCase();
          const searchLast = (newMember.lastName ?? '').trim().toLowerCase();
          const alreadyExists = store.appStore.allPersons().some((p) =>
            (p.firstName ?? '').trim().toLowerCase() === searchFirst &&
            (p.lastName ?? '').trim().toLowerCase() === searchLast);
          if (alreadyExists) {
            if (!await confirm(store.alertController, store.i18n.create_alreadyMember(), store.i18n.ok(), store.i18n.cancel(), true)) return;
          }

          const personKey = await store.personService.create(convertFormToNewPerson(newMember, tenantId), store.currentUser());
          store.appStore.reloadPersons();
          const avatarKey = `person.${personKey}`;
          if (newMember.email.length > 0) {
            this.saveAddress(convertNewMemberFormToEmailAddress(newMember, tenantId), avatarKey);
          }
          if (newMember.phone.length > 0) {
            this.saveAddress(convertNewMemberFormToPhoneAddress(newMember, tenantId), avatarKey);
          }
          if (newMember.web.length > 0) {
            this.saveAddress(convertNewMemberFormToWebAddress(newMember, tenantId), avatarKey);
          }
          if (newMember.city.length > 0 && canWritePostal(store.currentUser(), avatarKey)) {
            this.saveAddress(convertNewMemberFormToPostalAddress(newMember, tenantId), avatarKey);
          }
          if (newMember.orgKey.length > 0 && newMember.category.length > 0) {
            const created = await this.saveMembership(newMember, personKey);
            if (created) {
              await this.proposeNewsletter({
                orgKey: newMember.orgKey, orgModelType: GroupModelName, memberKey: personKey ?? '', memberModelType: PersonModelName,
                memberName1: newMember.firstName, memberName2: newMember.lastName,
              }, 'add');
            }
          }
          this.refreshData();
        }
      },

        /**
       * Add the membership to the new person and make it a member.
       * We do not want to use MembershipService.create() in order to avoid the dependency to the membership module
       * @param vm  the form data for a new member
       * @param personKey the key of the newly created person
       */
      async saveMembership(vm: MemberNewFormModel, personKey?: string): Promise<string | undefined> {
        if (!personKey || personKey.length === 0) {
          console.warn('MembershipStore.saveMembership: personKey is empty, cannot save membership');
          return undefined;
        }
        const mcatAbbreviation = getCatAbbreviation(store.membershipCategory(), vm.category);
        const membership = convertNewMemberFormToMembership(vm, personKey, store.tenantId(), mcatAbbreviation);
        membership.index = 'mn:' + membership.memberName1 + ' ' + membership.memberName2 + ' mk:' + membership.memberKey + ' ok:' + membership.orgKey;
        // Consequences of a new membership (notify the treasurer, …) are workflow rules
        // evaluated server-side by the memberships trigger — spec 1.35, no client code.
        return await store.firestoreService.createModel<MembershipModel>(MembershipCollection, membership, store.i18n.create_conf(), store.i18n.create_error(), store.appStore.currentUser());
      },

      saveAddress(address: AddressModel, avatarKey: string): void {
        address.parentKey = avatarKey;
        store.addressService.create(address, store.currentUser());
      },

      /**
       * Show a modal to edit an existing membership.
       * @param membership the membership to edit
       */
      async edit(membership?: MembershipModel, readOnly = true, isNew = false, proposalNote = ''): Promise<void> {
        if (!membership) return;

        const modal = await store.modalController.create({
          component: MembershipEditModal,
          componentProps: {
            membership,
            currentUser: store.currentUser(),
            tagModel: 'membership',
            isNew,
            priv: store.privacySettings(),
            mcat: store.membershipCategory(),
            readOnly,
            proposalNote
          }
        });
        modal.present();
        const { data, role } = await modal.onDidDismiss();
        if (role === 'confirm' && data && !readOnly) {
          if (isMembership(data, store.tenantId())) {
            // the category list of the org that was saved: it may be another one than the org of this store
            const mcatKey = store.appStore.getOrg(data.orgKey)?.membershipCategoryKey;
            const mcat = (mcatKey ? store.appStore.tryGetCategory(mcatKey) : undefined) ?? store.membershipCategory();
            data.relLog = getRelLogEntry(data.dateOfEntry, getCatAbbreviation(mcat, data.category));
            // memberBirthYear can no longer be derived from the person doc (spec 1.19
            // Phase 4 strip) — resolve it from the vault when the form left it empty.
            if (data.memberModelType === PersonModelName && !data.memberBirthYear && data.memberKey) {
              const dobByKey = await this.loadVaultDobs([data.memberKey]);
              data.memberBirthYear = getBirthYear(dobByKey.get(data.memberKey) ?? '');
            }
            if (!data.okey) {
              // create new membership. The follow-up tasks are workflow rules (spec 1.35),
              // evaluated server-side by the memberships trigger.
              store.membershipService.create(data, store.currentUser());
              if (data.orgModelType === GroupModelName && data.memberModelType === PersonModelName) {
                // invite the new member to the group's Matrix chat room
                try {
                  const matrix = await store.matrixService();
                  await matrix.inviteToGroupRoom(data.orgKey, data.memberKey);
                } catch (err) {
                  console.warn('MembershipStore.edit: Could not invite to group chat:', err);
                }
                await this.proposeNewsletter(data, 'add');
              }
            } else { // update existing membership
              store.membershipService.update(data, store.currentUser());
            }
          }
        }
        this.refreshData();
      },

      /**
         * Ask user for the end date of an existing membership and end it.
         * We do not archive memberships as we want to make them visible for entries & exits.
         * Therefore, we end an membership by setting its validTo date.
         * @param membership the membership to end
         */
      async end(membership: MembershipModel, endDate?: string, readOnly = true): Promise<void> {
        if (!membership || readOnly) return;
        if (!endDate) {
          endDate =  await selectDate(store.modalController, getTodayStr(DateFormat.IsoDate), store.i18n.end_select(), store.i18n.end_intro());
        }
        if (!endDate) { 
          warn('MembershipStore.end: no end date selected, cannot end membership');
          return;
        }
        const sDate = convertDateFormatToString(endDate.substring(0, 10), DateFormat.IsoDate, DateFormat.StoreDate, false);
        const ended = await store.membershipService.endMembershipByDate(membership, sDate, store.currentUser());
        if (ended) await this.proposeNewsletter(membership, 'end');
        // No eager kickFromGroupRoom here: onMembershipDocWritten does the removal server-side
        // and is date-aware (spec 1.34) — kicking from the client would throw a member with a
        // FUTURE exit date out of their rooms months early. The follow-up tasks (treasurer,
        // resourceAdmin) are workflow rules evaluated server-side (spec 1.35).
      },

      /**
       * Exports the member of the given membership as a vCard (.vcf), importable into
       * Apple/Google Contacts (spec 17_spec-vcard-export). The actual scope of the export
       * (favorites-only vs. full, with/without a scope dialog) is decided by the caller's
       * role and re-enforced server-side by the `vcardExport` callable. The membership only
       * provides the target identity; `readOnly` does not gate it (export is a read operation).
       * @param membership the membership whose member (person or org) is exported
       */
      async downloadVcard(membership: MembershipModel): Promise<void> {
        if (!membership) return;
        const kind = membership.memberModelType === PersonModelName ? 'person' : 'org';
        const target: VcardExportTarget = {
          okey: membership.memberKey,
          displayName: kind === 'person'
            ? getFullName(membership.memberName1, membership.memberName2)
            : (membership.memberName2 || membership.memberName1),
        };
        await store.vcardExportService.exportSingle(target, kind, store.currentUser()?.roles, store.appStore.tenantId());
      },

      /**
       * Creates a direct message room between the current user and the given member (membership.memberKey)
       * Opens the Chat Page and preselects this room.
       * @param membership the membership represents the other end of the direct chat.
       * 
       */
      async chat(membership: MembershipModel): Promise<void> {
        if (this.isChatBlocked()) {
          await this.showChatBlockedNotice();
          return;
        }
        try {
          // Matrix is initialized in the background after login (MatrixInitializationService).
          // Await the idempotent, promise-cached init so opening a direct chat works even
          // before the user has visited the chat overview (which otherwise primes the client).
          const matrix = await store.matrixService();
          await matrix.ensureInitialized();
          const room = await matrix.createDirectRoom(membership.memberKey);
          void store.activityService.log('chat', 'createdirect', store.currentUser(), `SUCCESS: ${membership.memberKey}`);
          await navigateByUrl(store.router, '/private/chat/c-contentpage', { selectedRoom: room.roomId });
        } catch (error) {
          if (isChatBlockedError(error, this.isChatBlocked())) {
            await this.showChatBlockedNotice();
            return;
          }
          const msg = error instanceof Error ? error.message : 'Could not start chat';
          void store.activityService.log('chat', 'createdirect', store.currentUser(), `ERROR: ${membership.memberKey} ${msg}`);
          await showToast(store.toastController, msg);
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

      async isPersonUser(personKey: string): Promise<boolean> {
        return store.firestoreService.isPersonUser(personKey);
      },

      async changeMembershipCategory(membership?: MembershipModel, readOnly = true): Promise<void> {
        if (readOnly || !membership) return;
        this.setOrgId(membership.orgKey);
        const membershipCategory = store.membershipCategory();
        if (membershipCategory) {
          const { CategoryChangeModal } = await import('./membership-category-change.modal');
          const modal = await store.modalController.create({
            component: CategoryChangeModal,
            componentProps: {
              membership,
              membershipCategory,
              currentUser: store.currentUser()
            }
          });
          modal.present();
          const { data, role } = await modal.onDidDismiss();
          if (role === 'confirm' && data !== undefined) {   // result is vm: CategoryChangeFormModel
            // The category write emits membership.categoryChanged; who gets told about a
            // switch to passive is a workflow rule now (spec 1.35), not an if block here.
            await store.membershipService.saveMembershipCategoryChange(membership, data, membershipCategory, store.currentUser());
          }
          this.refreshData();
        }
      },


      /**
       * «Export …»: the picker of the export kinds (each says what its file contains), then the chosen export of the listed memberships.
       * Closing the picker exports nothing. The SRV list ignores the filter, as before.
       */
      async chooseExport(memberships: MembershipModel[], kinds: MembershipExportKind[]): Promise<void> {
        const { MembershipExportModal } = await import('./membership-export.modal');
        const modal = await store.modalController.create({
          component: MembershipExportModal,
          componentProps: { i18n: store.i18n, kinds },
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<MembershipExportKind>();
        if (role !== 'confirm' || !data) return;
        await this.export(data, memberships);
      },

      async export(type: string, memberships: MembershipModel[]): Promise<void> {
        let keys: (keyof MembershipModel)[] = [];
        const table: string[][] = [];
        const fn = generateRandomString(10) + '.' + ExportFormats[ExportFormat.XLSX].abbreviation;
        let tableName = '';

        // Batch-load all favorite postal addresses once for all export types
        const postalQuery = getSystemQuery(store.tenantId());
        postalQuery.push({ key: 'addressChannel', operator: '==', value: 'postal' });
        const allPostal = await store.firestoreService.getDataOnce<AddressModel>(AddressCollection, postalQuery, 'none');
        // one row per person: the CURRENT favorite, never a past or future residence (spec 1.164 §7.3)
        const postalRowsByPersonKey = new Map<string, AddressModel[]>();
        for (const a of allPostal) {
          if (a.parentKey?.startsWith('person.')) {
            const personKey = a.parentKey.substring('person.'.length);
            postalRowsByPersonKey.set(personKey, [...(postalRowsByPersonKey.get(personKey) ?? []), a]);
          }
        }
        const postalByPersonKey = new Map<string, AddressModel>();
        for (const [personKey, rows] of postalRowsByPersonKey) {
          const current = pickCurrentFavoritePostal(rows);
          if (current) postalByPersonKey.set(personKey, current);
        }

        // email and phone for getMemberContact(); the raw export has none
        if (type !== 'raw') await store.appStore.loadDirectory();

        switch(type) {
          case 'raw':
            keys = Object.keys(new MembershipModel(store.appStore.tenantId())) as (keyof MembershipModel)[];
            table.push(keys);
            tableName = 'Rohdaten Mitgliedschaften';
            break;
          case 'srv':
            table.push(['Clubname', 'MGRART_Titel', 'Beitrag', 'LastName', 'FirstName', 'SrvId', 'Birthday', 'Street', 'Postcode', 'City', 'Mobile', 'Email', 'Funktion', 'Kommentar']);
            await this.exportSrv(table, postalByPersonKey);
            await exportCsv(table, fn, 'SRV Mitgliedschaften', { feature: 'membership', pii: true });
            return;
          case 'address':
            table.push(['Vorname', 'Name', 'Strasse', 'PLZ', 'Ort', 'Tel', 'E-Mail']);
            for (const member of memberships) {
              const person = store.appStore.getPerson(member.memberKey);
              if (!person) continue;
              table.push(convertToAddressDataRow(person, this.getMemberContact(member.memberKey), postalByPersonKey.get(member.memberKey)));
            }
            await exportCsv(table, fn, 'Adressliste', { feature: 'membership', pii: true });
            return;
          case 'clubdesk': {
            table.push(['Vorname', 'Nachname', 'Geschlecht', 'Anrede', 'Adresse', 'Ort', 'PLZ', 'Land', 'E-Mail', 'Telefon', 'Geburtsdatum', 'Eintritt', 'BexioId', 'Kategorie', 'Status', 'Funktion', 'RelLog']);
            const dobByKey = await this.loadVaultDobs(memberships.map(m => m.memberKey));
            for (const member of memberships) {
              const person = store.appStore.getPerson(member.memberKey);
              if (!person) continue;
              table.push(convertToClubdeskImportRow(member, person, this.getMemberContact(member.memberKey, dobByKey), postalByPersonKey.get(member.memberKey)));
            }
            await exportCsv(table, fn, 'Clubdesk Import', { feature: 'membership', pii: true });
            return;
          }
          case 'member':
            keys = ['memberId', 'memberName1', 'memberName2', 'memberBirthYear', 'dateOfEntry', 'memberCategory', 'orgFunction'] as (keyof MembershipModel)[];
            table.push(['Mitgliedschafts-Nr', 'Vorname', 'Name', 'Jahrgang', 'Eintrittsdatum', 'Kategorie', 'Funktion']);
            tableName = 'Mitglieder';
            break;
          default:
            console.error(`MembershipStore.export: unknown export type ${type}`);
            return;
        }
        for (const member of memberships) {
          table.push(getDataRow<MembershipModel>(member, keys));
        }
        await exportCsv(table, fn, tableName, { feature: 'membership', pii: true });
      },

      async exportSrv(table: string[][], postalByPersonKey: Map<string, AddressModel>): Promise<void> {
        // hardcoded and not considering any current membership filters.
        // That's why it can be used from any membership (SCS, SRV, other).
        // Get all persons
        const persons = store.appStore.allPersons();
        // Get all memberships (stateless)
        const allMemberships = store.allMembershipsResource.value() ?? [];
        const lastYear = (new Date()).getFullYear() - 1;

        // select the exported persons first, then batch-load their full dob from the vault
        const rows: { person: PersonModel; currentScs?: MembershipModel; lastYearExit?: MembershipModel; currentSrv?: MembershipModel }[] = [];
        for (const person of persons) {
          // Current SCS membership (active, orgKey = SCS org, memberModelType = 'person')
          const currentScs = allMemberships.find(m => m.memberKey === person.okey && m.orgKey === 'scs' && m.state === 'active' && m.dateOfExit === END_FUTURE_DATE_STR);
          // SCS exit in last year
          const lastYearExit = allMemberships.find(m => m.memberKey === person.okey && m.orgKey === 'scs' && m.dateOfExit?.startsWith(lastYear.toString()));

          // Current SRV membership (active, orgKey = SRV org, memberModelType = 'person')
          const currentSrv = allMemberships.find(m => m.memberKey === person.okey && m.orgKey === 'srv' && m.state === 'active' && m.dateOfExit === END_FUTURE_DATE_STR);

          // we export a row for each person with a current SCS membership or an exit in the last year or a current SRV membership
          if (currentScs || currentSrv) {
            rows.push({ person, currentScs, lastYearExit, currentSrv });
          }
        }
        const dobByKey = await this.loadVaultDobs(rows.map(r => r.person.okey));
        for (const r of rows) {
          table.push(convertToSrvDataRow(r.person, this.getMemberContact(r.person.okey, dobByKey), r.currentScs, r.lastYearExit, r.currentSrv, postalByPersonKey.get(r.person.okey)));
        }
      },

      /**
       * Contact data of one member for exports (privacy 1.19 Phase 4): email/phone from the
       * address-directory projection, full dob from a preceding loadVaultDobs() batch.
       */
      getMemberContact(personKey: string, dobByKey?: Map<string, string>): MemberContact {
        const directory = store.appStore.getDirectoryEntry(`person.${personKey}`);
        return {
          email: directory?.favEmail ?? '',
          phone: directory?.favPhone ?? '',
          dateOfBirth: dobByKey?.get(personKey) ?? ''
        };
      },

      /**
       * Batch-loads the full dateOfBirth (StoreDate) per person key from the vault via the
       * getAddressView callable (memberAdmin tier, D-P4-1), chunked to the callable's
       * 50-key limit. Persons without a dob vault entry are missing from the map.
       */
      async loadVaultDobs(personKeys: string[]): Promise<Map<string, string>> {
        const dobByKey = new Map<string, string>();
        const keys = [...new Set(personKeys.filter(k => !!k))];
        for (let i = 0; i < keys.length; i += 50) {
          const chunk = keys.slice(i, i + 50).map(k => `person.${k}`);
          try {
            const result = await store.getAddressViewFn({ parentKeys: chunk });
            for (const [parentKey, addresses] of Object.entries(result.data.views ?? {})) {
              const dob = addresses.find(a => a.addressChannel === 'dob')?.dob;
              if (dob) dobByKey.set(parentKey.substring('person.'.length), dob);
            }
          } catch (error) {
            warn(`MembershipStore.loadVaultDobs: getAddressView failed for chunk ${i / 50}: ${error}`);
          }
        }
        return dobByKey;
      },

      /**
       * Stores the manual order of a group's members after a drag in the group's member list: every member
       * gets its 1-based position as sortOrder; only the changed ones are written, in one batch.
       * The list is live, so the new order arrives through allMembershipsResource.
       */
      async saveGroupMemberOrder(ordered: MembershipModel[]): Promise<void> {
        if (store.orgType() !== 'group') return;
        const changes = getSortOrderChanges(ordered.filter(m => m.orgKey === store.orgId() && !!m.okey));
        if (changes.length === 0) return;
        try {
          await store.firestoreService.commitBatch('saveGroupMemberOrder', (batch) => {
            for (const { okey, sortOrder } of changes) {
              batch.update(doc(store.firestoreService.firestore, MembershipCollection, okey), { sortOrder });
            }
          });
        } catch (ex) {
          warn(`MembershipStore.saveGroupMemberOrder: ${ex}`);
          await showToast(store.toastController, store.i18n.reorder_error());
        }
      },

      /**
       * After a person was added to / removed from a group that offers its own newsletter, asks whether to
       * (un)subscribe that person too (spec 1.213 §5.5). «Nein» does nothing; a failure shows a toast and never
       * undoes the membership change. A group-scope subscription ends server-side, so `end` does not ask for it.
       */
      async proposeNewsletter(
        m: Pick<MembershipModel, 'orgKey' | 'orgModelType' | 'memberKey' | 'memberModelType' | 'memberName1' | 'memberName2'>,
        event: MembershipNewsletterEvent,
      ): Promise<void> {
        try {
          if (m.orgModelType !== GroupModelName || m.memberModelType !== PersonModelName || !m.memberKey) return;
          const group = store.appStore.getGroup(m.orgKey);
          const featureOn = store.featureStore.isEnabled()('newsletter');
          if (!group?.hasNewsletter || !featureOn) return;
          const newsletter = await store.firestoreService.readModelOnce<GroupModel>(GroupCollection, groupNewsletterKey(m.orgKey));
          const question = newsletterQuestionFor(group, newsletter, event, featureOn);
          if (!question) return;
          const tenantId = store.tenantId();
          // the person's active subscription decides whether the question makes sense at all
          const subs = await firstValueFrom(store.newsletterService.listByGroup(tenantId, question.newsletterKey));
          const active = subs.find((s) => s.personKey === m.memberKey && isActiveSubscription(s));
          if (event === 'add' ? !!active : !active) return;
          const name = getFullName(m.memberName1, m.memberName2);
          const key = event === 'add' ? store.i18n.newsletter_subscribe_ask() : store.i18n.newsletter_unsubscribe_ask();
          const message = fill(key, { name, newsletter: question.newsletterName });
          if (!await confirm(store.alertController, message, store.i18n.ok(), store.i18n.cancel(), true)) return;
          try {
            if (event === 'add') {
              await store.newsletterService.addSubscribers(tenantId, question.newsletterKey, [m.memberKey]);
              await showToast(store.toastController, fill(store.i18n.newsletter_subscribed(), { name }));
            } else if (active) {
              await store.newsletterService.leave(tenantId, active.okey);
              await showToast(store.toastController, fill(store.i18n.newsletter_unsubscribed(), { name }));
            }
          } catch (err) {
            console.error('MembershipStore.proposeNewsletter: newsletter change failed', err);
            await showToast(store.toastController, store.i18n.newsletter_error());
          }
        } catch (err) {
          console.warn('MembershipStore.proposeNewsletter: skipped', err);
        }
      },

      async delete(membership?: MembershipModel, readOnly = true): Promise<void> {
        if (!membership || readOnly) return;
        const confirmMessage = store.orgType() === 'group' ? store.i18n.delete_group() : store.i18n.delete_confirm();
        const result = await confirm(store.alertController, confirmMessage, store.i18n.ok(), store.i18n.cancel(), true);
        if (result === true) {
          const deleted = await store.membershipService.delete(membership);
          if (deleted) await this.proposeNewsletter(membership, 'end');
          this.refreshData();  
        }
      },

      // persons, orgs, active, applied, passive, cancelled, deceased, entries, exits, all, memberships
      /** The memberships currently shown by the given list tab. */
      getFilteredMemberships(listId: string): MembershipModel[] {
        switch (listId) {
          case 'orgs': return store.filteredOrgs() ?? [];
          case 'active': return store.filteredActive();
          case 'applied': return store.filteredApplied();
          case 'passive': return store.filteredPassive();
          case 'cancelled': return store.filteredCancelled();
          case 'deceased': return store.filteredDeceased();
          case 'entries': return store.filteredEntries();
          case 'exits': return store.filteredExits();
          case 'all':
          case 'memberships':
          case 'persons': return store.filteredPersons() ?? [];
          default: return [];
        }
      },

      async copyEmailAddresses(listId: string, readOnly = true): Promise<void> {
        const persons = store.appStore.allPersons();
        const memberKeySet = new Set(this.getFilteredMemberships(listId).map(m => m.memberKey));
        const filteredPersons = persons.filter(p => p.okey && memberKeySet.has(p.okey));

        await store.appStore.loadDirectory(filteredPersons.map(p => `person.${p.okey}`));
        const mainEmails = getMainEmailAddresses(filteredPersons, (p) => store.appStore.getDirectoryEntry(`person.${p.okey}`)?.favEmail);

        const ccQuery = getSystemQuery(store.tenantId());
        ccQuery.push({ key: 'addressChannel', operator: '==', value: 'email' });
        ccQuery.push({ key: 'isCc', operator: '==', value: true });
        const allCcAddresses = await store.firestoreService.getDataOnce<AddressModel>(AddressCollection, ccQuery, 'none');
        const ccEmails = getCcEmailAddresses(filteredPersons, allCcAddresses);

        const modal = await store.modalController.create({
          component: EmailAddressesModal,
          componentProps: { mainEmails, ccEmails, canChange: !readOnly }
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<{ memberKey: string; readOnly: boolean }>();
        if (role === 'navigate' && data?.memberKey) {
          const person = store.appStore.getPerson(data.memberKey);
          if (!person || !store.personEditModal) return;
          const PersonEditModal = await store.personEditModal();
          const personModal = await store.modalController.create({
            component: PersonEditModal,
            componentProps: {
              person,
              currentUser: store.currentUser(),
              tagModel: PersonModelName,
              tenantId: store.tenantId(),
              genders: store.genders(),
              readOnly: data.readOnly
            }
          });
          personModal.present();
          const { data: personData, role: personRole } = await personModal.onDidDismiss();
          if (personRole === 'confirm' && personData && !data.readOnly) {
            await store.personService.update(personData, store.currentUser());
          }
        }
      },

      /**
       * Opens the comm center (spec 1.145) for the currently filtered members: the composer with its Zustellung
       * table, which sends the email part in throttled blocks.
       * A group admin without `memberAdmin` or `privileged` may not write the mail queue: their
       * mail goes through `sendGroupEmail`, which checks the recipients against the group.
       */
      async openCommCenter(listId: string): Promise<void> {
        const memberKeySet = new Set(this.getFilteredMemberships(listId).map(m => m.memberKey));
        const filteredPersons = store.appStore.allPersons().filter(p => p.okey && memberKeySet.has(p.okey));
        await store.appStore.loadDirectory(filteredPersons.map(p => `person.${p.okey}`));
        const recipients = toVersandRecipients(filteredPersons, (p) => store.appStore.getDirectoryEntry(`person.${p.okey}`)?.favEmail);
        const mayQueue = hasRole('privileged', store.currentUser()) || hasRole('memberAdmin', store.currentUser());
        await openBulkEmailFlow({
          modalController: store.modalController,
          firestoreService: store.firestoreService,
          appStore: store.appStore,
          tenantId: store.tenantId(),
        }, recipients, undefined, mayQueue ? undefined : (mail) => this.sendGroupEmail(mail), mayQueue ? undefined : store.orgId());
      },

      /** Throws to report a failure: the composer shows the text and stays open. */
      async sendGroupEmail(mail: ComposedEmail): Promise<void> {
        const { to, cc, bcc, subject, body, layout, attachmentName, extraAttachments } = mail;
        try {
          await store.sendGroupEmailFn({ tenantId: store.tenantId(), groupKey: store.orgId(), to, cc, bcc, subject, body, layout, attachmentName, attachments: extraAttachments });
        } catch (e) {
          warn(`MembershipStore.sendGroupEmail: ${(e as Error).message}`);
          throw new Error(store.i18n.send_group_email_error());
        }
      },

      async editPerson(membership?: MembershipModel, readOnly = true): Promise<void> {
        if (!membership) return;
        // AppStore loads persons once per session: a person created after that (by another
        // admin, or a flow that skipped reloadPersons()) is missing from the cache, so fall back
        // to reading the document instead of silently doing nothing.
        const person = store.appStore.getPerson(membership.memberKey)
          ?? await firstValueFrom(store.personService.read(membership.memberKey));
        if (!person || !store.personEditModal) {
          console.warn(`MembershipStore.editPerson: person ${membership.memberKey} not found`);
          return;
        }
        const PersonEditModal = await store.personEditModal();
        const modal = await store.modalController.create({
          component: PersonEditModal,
          componentProps: {
            person,
            currentUser: store.currentUser(),
            tagModel: PersonModelName,
            tenantId: store.tenantId(),
            genders: store.genders(),
            readOnly
          }
        });
        modal.present();
        const { data, role } = await modal.onDidDismiss();
        if (role === 'confirm' && data && !readOnly) {
          await store.personService.update(data, store.currentUser());
        }
      },

      async copy(value: string, label?: string): Promise<void> {
        await copyToClipboardWithConfirmation(store.toastController, value ?? '', label);
      },

      async sendEmail(membership: MembershipModel): Promise<void> {
        await this.loadContact(membership);
        const email = this.getEmail(membership);
        if (email) {
          return await browseUrl(`mailto:${email}`, '');
        }
      },

      /** Starts a video call with the member (spec 1.187); the launcher shows its own refusal toasts. */
      async videoCall(membership: MembershipModel): Promise<void> {
        const launcher = await store.videoCallLauncher();
        await launcher.start({ inviteeKeys: [membership.memberKey], origin: 'person' });
      },

      async call(membership: MembershipModel): Promise<void> {
        await this.loadContact(membership);
        const phone = this.getPhone(membership);
        if (phone) {
          return await browseUrl(`tel:${phone}`, '');
        }
      },

      /** bexio while the own books are bexio-managed, natively after the cut-over (spec 1.68). */
      async createInvoice(membership: MembershipModel): Promise<void> {
        await (await store.memberInvoiceService()).createFor(membership);
      }
    }
  }),
);


@Injectable({
  providedIn: 'root'
})
export class MembershipStore extends _MembershipStore {
  constructor() {
    super();
  }
}