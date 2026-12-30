import { computed, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { FirestoreService, ChatStatusService } from '@okr/shared-data-access';
import { AppStore, SelectedBooks } from '@okr/shared-feature';
import { AddressCollection, AddressModel, CategoryListModel, DefaultLanguage, MembershipCollection, MembershipModel, OrgModel, PersonCollection, PersonModel, PersonModelName, ResourceModel } from '@okr/shared-models';
import { AlertService, copyToClipboardWithConfirmation, getCcEmailAddresses, getMainEmailAddresses, lazyService, navigateByUrl, showToast } from '@okr/shared-util-angular';
import { chipMatches, debugItemLoaded, pickCurrentFavoritePostal, getSystemQuery, hasRole, isPerson, nameMatches, PHOTO_USAGE_ALL, photoUsageMatches, chatBlockedAlertMessage, isChatBlockedError, isJournalGuestPerson } from '@okr/shared-util-core';
import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';
import { EmailAddressesModal, MapViewModal, openReport } from '@okr/shared-ui';
import { openBulkEmailFlow, toVersandRecipients } from '@okr/content-pdf-template-feature';
import { Languages } from '@okr/shared-categories';
import { I18nService } from '@okr/shared-i18n';

import { AddressService, GeocodingService } from '@okr/subject-address-data-access';
import { PersonService } from '@okr/subject-person-data-access';
import { convertFormToNewPerson, convertNewPersonFormToEmailAddress, convertNewPersonFormToMembership, convertNewPersonFormToPhoneAddress, convertNewPersonFormToPostalAddress, convertNewPersonFormToWebAddress, PersonFormModel, PersonNewFormModel, PERSON_I18N_KEYS, PersonI18n, PersonDuplicateCandidate, ReconcilableField, SensitivePersonData, favMismatchFindings, findFavMismatches, personDateCandidates, saveChangedSensitive } from '@okr/subject-person-util';
import { browseUrl, getDirectoryPostalAddress, readsAddressVault, stringifyPostalAddress } from '@okr/subject-address-util';

import { AvatarService } from '@okr/avatar-data-access';
import { openDateAnalysis } from '@okr/avatar-ui';
import { ContactsDavService, VcardExportService, VcardImportService } from '@okr/vcard-feature';
import { ActivityService } from '@okr/activity-data-access';
import { activeFirebaseApp } from '@okr/shared-config';


export type PersonState = {
  orgId: string;
  personKey: string | undefined;

  // filter
  searchTerm: string;
  selectedTag: string;
  selectedGender: string;
  // the photo declaration (usageImages) — the filter that makes it consultable (D-P4-10)
  selectedPhotoUsage: string;
};
export const initialState: PersonState = {
  orgId: '',
  personKey: undefined,

  // filter
  searchTerm: '',
  selectedTag: '',
  selectedGender: 'all',
  selectedPhotoUsage: PHOTO_USAGE_ALL,
};

export const PersonStore = signalStore(
  withState(initialState),
  withProps(() => ({
    personService: inject(PersonService),
    addressService: inject(AddressService),
    avatarService: inject(AvatarService),
    router: inject(Router),
    appStore: inject(AppStore),
    selectedBooks: inject(SelectedBooks),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    chatStatus: inject(ChatStatusService),
    toastController: inject(ToastController),
    geocodeService: inject(GeocodingService),
    // Lazy: a static import here would drag matrix-js-sdk before the LCP (spec 1.49, F1).
    matrixService: lazyService(inject(Injector), () =>
      import('@okr/chat-data-access').then(m => m.MatrixChatService)),
    activityService: inject(ActivityService),
    vcardExportService: inject(VcardExportService),
    vcardImportService: inject(VcardImportService),
    contactsDavService: inject(ContactsDavService),
    i18nService: inject(I18nService),
  })),

  withComputed((state) => {
    return {
      // a travel-journal guest created by email (JOURNAL_GUEST_TAG, spec 1.232 §5.7) is no club person: listed only when
      // that tag is the chosen filter
      persons: computed(() => state.selectedTag() === JOURNAL_GUEST_TAG ? state.appStore.allPersons()
        : state.appStore.allPersons().filter((person: PersonModel) => !isJournalGuestPerson(person.tags))),
      // the books a scoped external id (bexio contact) can name: the ones this user can see (treasurers) plus the
      // app's default books. Never the app tenant — the books are not the deployment (accountingTenantId ≠ tenantId).
      accountingTenantIds: computed(() => [...new Set([...state.selectedBooks.available(), state.appStore.appConfig().defaultAccountingTenantId ?? ''])].filter((id) => id !== '')),
      // the date of death itself lives in the addresses vault ('dod' channel, spec 1.19);
      // persons carry only the isDeceased marker, which is what a list may filter on.
      deceased: computed(() => state.appStore.allPersons().filter((person: PersonModel) => person.isDeceased === true) ?? []),
      showGender: computed(() => hasRole(state.appStore.privacySettings().showGender, state.appStore.currentUser())),
      currentUser: computed(() => state.appStore.currentUser()),
      tenantId: computed(() => state.appStore.tenantId()),
      membershipCategoryKey: computed(() => state.appStore.getOrg(state.orgId())?.membershipCategoryKey ?? 'mcat'),
      defaultResource : computed(() => state.appStore.defaultResource() ?? new ResourceModel(state.appStore.env.tenantId)),
      defaultMcat: computed(() => state.appStore.tryGetCategory('mcat'))
    };
  }),

  withProps((store) => ({

    i18n: store.i18nService.translateAll(PERSON_I18N_KEYS),

    personResource: rxResource({
      params: () => ({
        personKey: store.personKey()
      }),
      stream: ({params}) => {
        return store.personService.read(params.personKey).pipe(
          debugItemLoaded('PersonStore.person', store.appStore.currentUser())
        );
      }
    })
  })),

  withComputed((state) => {
    return {
      // all persons
      personsCount: computed(() => state.persons().length ?? 0), 
      filteredPersons: computed(() => 
        state.persons().filter((person: PersonModel) => 
          nameMatches(person.index, state.searchTerm()) &&
          nameMatches(person.gender, state.selectedGender(), true) &&
          photoUsageMatches(person.usageImages, state.selectedPhotoUsage()) &&
          chipMatches(person.tags, state.selectedTag())) ?? []
      ),
      
      // deceased persons
      deceasedCount: computed(() => state.deceased().length ?? 0), 
      filteredDeceased: computed(() => 
        state.deceased()?.filter((person: PersonModel) => 
          nameMatches(person.index, state.searchTerm()) &&
          nameMatches(person.gender, state.selectedGender(), true) &&
          photoUsageMatches(person.usageImages, state.selectedPhotoUsage()) &&
          chipMatches(person.tags, state.selectedTag())) ?? []
      ),
      membershipCategory: computed<CategoryListModel | undefined>(() => state.appStore.tryGetCategory(state.membershipCategoryKey()) ?? state.defaultMcat()),
      isLoading: computed(() => state.personResource.isLoading()),

      // edit person
      person: computed(() => state.personResource.value()),
      // Privacy preferences (usage*) live on the person, which is tenant-readable, so this
      // works for all viewers (no users-collection query, no permission error).
      privacySettings: computed(() => state.appStore.getPersonPrivacySettings(state.personResource.value())),
    }
  }),

  withMethods((store) => {
    return {
        reset() {
            patchState(store, initialState);
        },

        reload() {
            store.personResource.reload();
        },

        /******************************** setters (filter) ******************************************* */
        setSearchTerm(searchTerm: string) {
            patchState(store, { searchTerm });
        },

        setSelectedGender(selectedGender: string) {
            patchState(store, { selectedGender });
        },

        setSelectedTag(selectedTag: string) {
            patchState(store, { selectedTag });
        },

        /** The photo declaration filter — see D-P4-10; only staff roles get the control. */
        setSelectedPhotoUsage(selectedPhotoUsage: string) {
            patchState(store, { selectedPhotoUsage });
        },

        setPersonKey(personKey: string): void {
            patchState(store, { personKey });
        },

        setOrgId(orgId: string): void {
            patchState(store, { orgId });
        },

        /******************************** getters ******************************************* */
        getTags(): string {
            return store.appStore.getTags(PersonModelName);
        },

        /**
         * Reads the vault-backed ssn/dob of a person (spec 1.19 Phase 4, D9). Both edit
         * surfaces need it: the modal seeds its form from edit() below, the routed
         * person-edit.page hydrates its form after the person stream has emitted.
         * Returns empty values when the caller may not read the vault.
         */
        async loadSensitive(personKey: string): Promise<SensitivePersonData> {
            return await store.personService.loadSensitive(personKey, store.currentUser());
        },

        /******************************** actions ******************************************* */
        async add(readOnly = true): Promise<void> {
            if (readOnly) return;
            const { PersonNewModal } = await import('./person-new.modal');
            const modal = await store.modalController.create({
                component: PersonNewModal,
                componentProps: { org: store.appStore.defaultGroup() ?? store.appStore.defaultOrg() }
            });
            modal.present();
            const { data, role } = await modal.onWillDismiss();
            if (role !== 'confirm' || !data) return;
            const p = data as PersonNewFormModel;

            // Cross-tenant duplicate search (callable; memberAdmin-gated server-side).
            const candidates = await store.personService.findDuplicates({
                firstName: p.firstName, lastName: p.lastName, dateOfBirth: p.dateOfBirth,
                favEmail: p.email, ssnId: p.ssnId,
            });

            if (candidates.length === 0) {
                await this.createNewPerson(p);
                return;
            }

            const { PersonDuplicateModal } = await import('./person-duplicate.modal');
            const dupModal = await store.modalController.create({
                component: PersonDuplicateModal,
                cssClass: ['modal-narrow', 'modal-fixed-height'],
                componentProps: { candidates, i18n: store.i18n }
            });
            dupModal.present();
            const { data: chosen, role: dupRole } = await dupModal.onWillDismiss();

            if (dupRole === 'create') {
                await this.createNewPerson(p);
            } else if (dupRole === 'select' && chosen) {
                await this.reusePerson(chosen as PersonDuplicateCandidate, p);
            }
        },

        /** Creates a brand-new person plus its address records and optional membership. */
        async createNewPerson(p: PersonNewFormModel): Promise<void> {
            const personKey = await store.personService.create(convertFormToNewPerson(p, store.tenantId()), store.currentUser());
            store.appStore.reloadPersons();
            const avatarKey = `person.${personKey}`;
            if ((p.email ?? '').length > 0) this.saveAddress(convertNewPersonFormToEmailAddress(p, store.tenantId()), avatarKey);
            if ((p.phone ?? '').length > 0) this.saveAddress(convertNewPersonFormToPhoneAddress(p, store.tenantId()), avatarKey);
            if ((p.web ?? '').length > 0) this.saveAddress(convertNewPersonFormToWebAddress(p, store.tenantId()), avatarKey);
            if ((p.city ?? '').length > 0) this.saveAddress(convertNewPersonFormToPostalAddress(p, store.tenantId()), avatarKey);
            if ((p.email ?? '').length > 0 || (p.phone ?? '').length > 0 || (p.web ?? '').length > 0 || (p.city ?? '').length > 0) {
                store.appStore.watchDirectoryEntry(avatarKey);
            }
            if (p.shouldAddMembership && (p.orgKey ?? '').length > 0 && (p.membershipCategory ?? '').length > 0) {
                await this.saveMembership(p, personKey);
            }
        },

        /**
         * Reuses an existing person: reconcile differing fields, share into the current tenant,
         * add any new contact channels, and optionally create a membership.
         */
        async reusePerson(candidate: PersonDuplicateCandidate, p: PersonNewFormModel): Promise<void> {
            const { PersonReconcileModal } = await import('./person-reconcile.modal');
            const recModal = await store.modalController.create({
                component: PersonReconcileModal,
                componentProps: { existing: candidate, form: p, i18n: store.i18n }
            });
            recModal.present();
            const { data: resolved, role } = await recModal.onWillDismiss();
            if (role !== 'confirm') return;

            await store.personService.mergeIntoTenant(
                candidate.okey, store.tenantId(),
                (resolved ?? {}) as Partial<Record<ReconcilableField, string>>);

            // Non-destructive: add contact channels not already represented by the person's fav fields.
            const avatarKey = `person.${candidate.okey}`;
            if ((p.email ?? '').length > 0 && p.email !== candidate.favEmail) this.saveSecondaryAddress(convertNewPersonFormToEmailAddress(p, store.tenantId()), avatarKey);
            if ((p.phone ?? '').length > 0 && p.phone !== candidate.favPhone) this.saveSecondaryAddress(convertNewPersonFormToPhoneAddress(p, store.tenantId()), avatarKey);
            if ((p.web ?? '').length > 0) this.saveSecondaryAddress(convertNewPersonFormToWebAddress(p, store.tenantId()), avatarKey);
            if ((p.city ?? '').length > 0) this.saveSecondaryAddress(convertNewPersonFormToPostalAddress(p, store.tenantId()), avatarKey);
            if (p.shouldAddMembership && (p.orgKey ?? '').length > 0 && (p.membershipCategory ?? '').length > 0) {
                await this.saveMembership(p, candidate.okey);
            }
            this.reload();
            store.appStore.reloadPersons();
            store.appStore.watchDirectoryEntry(avatarKey);
        },

        /**
         * Optionally add a membership to a person.
         * We do not want to use MembershipService.create() in order to avoid the dependency to the membership module
         * @param vm  the form data for a new person
         * @param personKey the key of the newly created person
         */
        async saveMembership(vm: PersonNewFormModel, personKey?: string): Promise<string | undefined> {
            if (!personKey || personKey.length === 0) {
                console.warn('PersonStore.saveMembership: personKey is empty, cannot save membership');
                return undefined;
            }
            const membership = convertNewPersonFormToMembership(vm, personKey, store.tenantId());
            // the tenant's default may be a group
            if (!store.appStore.getOrg(membership.orgKey) && store.appStore.getGroup(membership.orgKey)) membership.orgModelType = 'group';
            membership.index = 'mn:' + membership.memberName1 + ' ' + membership.memberName2 + ' mk:' + membership.memberKey + ' ok:' + membership.orgKey;
            return await store.firestoreService.createModel<MembershipModel>(MembershipCollection, membership, 
                store.i18n.add_membership_conf(), store.i18n.add_membership_error(), store.appStore.currentUser());
        },

        /**
         * Writes the ssn/dob/dod values the user changed into the vault. Answers what the next save compares with
         * and false when a value could not be saved (the error toast was shown).
         * @param loaded the values the form started from
         */
        async saveSensitive(person: PersonFormModel, loaded: SensitivePersonData): Promise<{ isSaved: boolean; saved: SensitivePersonData }> {
            return await saveChangedSensitive(person, loaded, async (channel, value) => {
                try {
                    return await store.personService.saveSensitiveChannel(person.okey, channel, value, store.currentUser());
                } catch (e) {
                    console.error('PersonStore.saveSensitive: the vault could not be read', e);
                    await store.alertService.showToast(store.i18n.update_error());
                    return false;
                }
            });
        },

        async save(person: PersonModel): Promise<void> {
            await (!person.okey ?
            store.personService.create(person, store.currentUser()) :
            store.personService.update(person, store.currentUser()));
            store.appStore.reloadPersons();
        },

        saveAddress(address: AddressModel, avatarKey: string): void {
            address.parentKey = avatarKey;
            store.addressService.create(address, store.currentUser());
        },

        /** Saves an address as NON-favorite (used when reusing an existing person who may already have favorites). */
        saveSecondaryAddress(address: AddressModel, avatarKey: string): void {
            address.isFavorite = false;
            this.saveAddress(address, avatarKey);
        },

        async saveAvatar(photo: File, okey: string): Promise<void> {
          if (!okey) return;
          await store.avatarService.saveAvatarPhoto(photo, okey, store.appStore.env.tenantId, PersonModelName);
          store.personResource.reload();
          store.appStore.reloadPersons();
        },

        async export(type: string): Promise<void> {
            console.log(`PersonStore.export(${type}) ist not yet implemented`);
        },

        /**
         * Export a single person as a vCard (.vcf), scoped by the caller's role
         * (spec 17). Routes through the VcardExportService → vcardExport callable.
         */
        async exportVcard(person: PersonModel): Promise<void> {
            const displayName = `${person.firstName ?? ''} ${person.lastName ?? ''}`.trim() || person.lastName;
            await store.vcardExportService.exportSingle(
                { okey: person.okey, displayName },
                'person',
                store.currentUser()?.roles,
                store.tenantId()
            );
        },

        /**
         * vCard import (spec 2026-09-09). Routes through VcardImportService, which
         * owns the file dialog, the review modal and the commit — the store only
         * supplies roles, tenant and the current user.
         */
        async importVcards(): Promise<void> {
          await store.vcardImportService.importVcards(
            store.currentUser()?.roles, store.tenantId(), store.currentUser());
        },

        /** «Adressbuch auf Mac und iPhone» (spec 1.159): admin, behind the `contactsDav` feature block. */
        async openContactsDav(): Promise<void> {
          await store.contactsDavService.open(store.tenantId());
        },

        /**
         * «Datumsanalyse»: the persons of the list by date of birth or death. The full dates exist only in the address
         * vault, which its rule opens to privileged and memberAdmin; nothing is copied out of it.
         */
        async dateAnalysis(): Promise<void> {
          if (!hasRole('memberAdmin', store.currentUser())) return;
          let birthDates: Map<string, string>;
          let deathDates: Map<string, string>;
          try {
            [birthDates, deathDates] = await Promise.all([store.addressService.readVaultDates('dob'), store.addressService.readVaultDates('dod')]);
          } catch {
            await showToast(store.toastController, store.i18n.date_analysis_read_error());
            return;
          }
          await openDateAnalysis(store.modalController, 'person', [
            {
              key: 'birth',
              label: store.i18n.dateOfBirth_label(),
              hint: store.i18n.date_analysis_hint_birth(),
              candidates: personDateCandidates(store.persons(), 'birth', birthDates),
            },
            {
              key: 'death',
              label: store.i18n.dateOfDeath_label(),
              hint: store.i18n.date_analysis_hint_death(),
              candidates: personDateCandidates(store.persons(), 'death', deathDates),
            },
          ]);
        },

        /**
         * Admin-only data check from the person context menu: compares each person's cached favZipCode
         * with their favorite postal address. The report offers one repair per row (copy the address
         * value into the person); after each repair the data is re-read and the report re-opened,
         * until it is closed, a finding is opened, or a repair fails.
         */
        async checkFavAddresses(): Promise<void> {
          if (!hasRole('admin', store.currentUser())) return;
          const tenantId = store.tenantId();
          const dbQuery = getSystemQuery(tenantId);
          for (;;) {
            // strict reads: getDataOnce turns a failed read into [], which would report every person
            // with a zip as a mismatch against an "empty" address list
            let persons: PersonModel[];
            let addresses: AddressModel[];
            try {
              [persons, addresses] = await Promise.all([
                store.firestoreService.getDataOnceStrict<PersonModel>(PersonCollection, dbQuery, 'lastName', 'asc'),
                store.firestoreService.getDataOnceStrict<AddressModel>(AddressCollection, dbQuery, 'parentKey', 'asc'),
              ]);
            } catch {
              await showToast(store.toastController, store.i18n.check_fav_read_error());
              return;
            }
            const mismatches = findFavMismatches(persons, addresses);
            const result = await openReport(store.modalController, {
              title: store.i18n.check_fav_title(),
              kind: 'check',
              explanation: store.i18n.check_fav_explanation(),
              findings: favMismatchFindings(mismatches, {
                detail: store.i18n.check_fav_detail(),
                noValue: store.i18n.check_fav_no_value(),
                toPerson: store.i18n.check_fav_to_person(),
              }),
              ranAt: new Date(),
            });
            if (result?.kind !== 'action' || result.actionId !== 'toPerson') return;
            const mismatch = mismatches.find(m => `${m.personKey}:${m.field}` === result.findingId);
            if (!mismatch) return;
            const person = persons.find(p => p.okey === mismatch.personKey);
            if (!person) return;
            person[mismatch.field] = mismatch.fromAddress;
            // updateModel reports a failed write itself (toast / Sentry) and resolves undefined:
            // stop here, a re-opened report would only offer the same failing repair again
            const key = await store.firestoreService.updateModel(PersonCollection, person);
            if (!key) return;
          }
        },

        async edit(person: PersonModel, readOnly = true): Promise<void> {
            // ssn/dob are NOT passed in: PersonEditModal hydrates them from the addresses
            // vault itself (spec 1.19 Phase 4, D9), so every opener of that modal is correct.
            const { PersonEditModal } = await import('./person-edit.modal');
            const modal = await store.modalController.create({
                component: PersonEditModal,
                componentProps: {
                    person,
                    currentUser: store.currentUser(),
                    tagModel: PersonModelName,
                    tenantId: store.tenantId(),
                    genders: store.appStore.getCategory('gender'),
                    readOnly
                }
            });
            modal.present();
            const { data, role } = await modal.onDidDismiss();
            if (role === 'confirm' && data && !readOnly) {
                if (isPerson(data, store.tenantId())) {
                    // save() also reloads appStore.allPersons: the list reads that one-shot
                    // load, so without it an edited person keeps its old values in the list
                    await this.save(data);
                    this.reload();
                }
            }
        },

        async delete(person?: PersonModel, readOnly = true): Promise<void> {
            if (!person || readOnly) return;
            const result = await store.alertService.confirm(store.i18n.delete_confirm(), true);
            if (result === true) {
                await store.personService.delete(person, store.currentUser());
                this.reset();
                store.appStore.reloadPersons();
            }
        },

        async copyEmailAddresses(readOnly = true): Promise<void> {
            const persons = store.filteredPersons();
            await store.appStore.loadDirectory(persons.map(p => `person.${p.okey}`));
            const mainEmails = getMainEmailAddresses(persons, (p) => store.appStore.getDirectoryEntry(`person.${p.okey}`)?.favEmail);

            const ccQuery = getSystemQuery(store.tenantId());
            ccQuery.push({ key: 'addressChannel', operator: '==', value: 'email' });
            ccQuery.push({ key: 'isCc', operator: '==', value: true });
            const allCcAddresses = await store.firestoreService.getDataOnce<AddressModel>(AddressCollection, ccQuery, 'none');
            const ccEmails = getCcEmailAddresses(persons, allCcAddresses);

            const modal = await store.modalController.create({
                component: EmailAddressesModal,
                componentProps: { mainEmails, ccEmails, canChange: !readOnly }
            });
            await modal.present();
            const { data, role } = await modal.onWillDismiss<{ memberKey: string; readOnly: boolean }>();
            if (role === 'navigate' && data?.memberKey) {
                const person = store.appStore.getPerson(data.memberKey);
                if (!person) return;
                const { PersonEditModal } = await import('./person-edit.modal');
                const personModal = await store.modalController.create({
                    component: PersonEditModal,
                    componentProps: {
                        person,
                        currentUser: store.currentUser(),
                        tagModel: PersonModelName,
                        tenantId: store.tenantId(),
                        genders: store.appStore.getCategory('gender'),
                        readOnly: data.readOnly
                    }
                });
                personModal.present();
                const { data: personData, role: personRole } = await personModal.onDidDismiss();
                if (personRole === 'confirm' && personData && !data.readOnly) {
                    await this.save(personData);
                    this.reload();
                }
            }
        },

        /**
         * Opens the comm center (spec 1.145) for the currently filtered persons: the composer with its Zustellung
         * table, which sends the email part in throttled blocks.
         */
        async openCommCenter(): Promise<void> {
          const persons = store.filteredPersons();
          await store.appStore.loadDirectory(persons.map(p => `person.${p.okey}`));
          const recipients = toVersandRecipients(persons, (p) => store.appStore.getDirectoryEntry(`person.${p.okey}`)?.favEmail);
          await openBulkEmailFlow({
            modalController: store.modalController,
            firestoreService: store.firestoreService,
            appStore: store.appStore,
            tenantId: store.tenantId(),
          }, recipients);
        },

        async copy(value: string, label: string): Promise<void> {
            await copyToClipboardWithConfirmation(store.toastController, value ?? '', label);
        },

        async sendEmail(email: string): Promise<void> {
            return await browseUrl(`mailto:${email}`, '');
        },
        
        async call(phone: string): Promise<void> {
            return await browseUrl(`tel:${phone}`, '');
        },

        /**
         * Creates a direct message room between the current user and the given person.
         * Opens the Chat Page and preselects this room.
         * @param person the person represents the other end of the direct chat.
         * 
         */
        async chat(person: PersonModel): Promise<void> {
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
            const room = await matrix.createDirectRoom(person.okey);
            await navigateByUrl(store.router, '/private/chat/c-contentpage', { selectedRoom: room.roomId });
          } catch (error) {
            if (isChatBlockedError(error, this.isChatBlocked())) {
              await this.showChatBlockedNotice();
              return;
            }
            const msg = error instanceof Error ? error.message : 'Could not start chat';
            void store.activityService.log('chat', 'createdirect', store.currentUser(), `ERROR: ${person.okey} ${msg}`);
            await showToast(store.toastController, msg);
          }
        },

        /** 1.107: true while the chat is blocked for the current person (read live, not captured). */
        isChatBlocked(): boolean {
          return store.chatStatus.isEffectivelyBlocked(store.currentUser()?.personKey);
        },

        /** 1.107: the admin's maintenance message (or the default) instead of an error toast. */
        async showChatBlockedNotice(): Promise<void> {
          await store.alertService.notify(
            store.i18n.chat_blocked_title(),
            chatBlockedAlertMessage(store.chatStatus.message(), store.i18n.chat_blocked_default()),
          );
        },

        async isPersonUser(personKey: string): Promise<boolean> {
            return store.firestoreService.isPersonUser(personKey);
        },

        /**
         * Open a user account for a person (memberAdmin/admin only). The same
         * operation runs automatically when the person gains an active membership in
         * the default org — see syncPersonAccount / onMembershipDocWritten (accountSync)
         * (planning/specs/2026-08-12-membership-account-sync-design.md).
         */
        async openUserAccount(person?: PersonModel): Promise<void> {
            if (!person) return;
            await this.syncUserAccount(person, 'open', store.i18n.open_account_conf());
        },

        /** Close a person's user account: deletes users/{uid}, keeps the Auth identity. */
        async closeUserAccount(person?: PersonModel): Promise<void> {
            if (!person) return;
            const confirmed = await store.alertService.confirm(store.i18n.close_account_confirm(), true);
            if (confirmed !== true) return;
            await this.syncUserAccount(person, 'close', store.i18n.close_account_conf());
        },

        async syncUserAccount(person: PersonModel, action: 'open' | 'close', confirmation: string): Promise<void> {
            try {
                const functions = getFunctions(activeFirebaseApp(), 'europe-west6');
                const syncPersonAccount = httpsCallable(functions, 'authAdmin');
                await syncPersonAccount({ op: 'syncPersonAccount', personKey: person.okey, tenantId: store.tenantId(), action });
                await showToast(store.toastController, confirmation);
            } catch (error) {
                const msg = error instanceof Error ? error.message : store.i18n.account_error();
                void store.activityService.log('user', action === 'open' ? 'create' : 'delete', store.currentUser(), `ERROR: ${person.okey} ${msg}`);
                await showToast(store.toastController, store.i18n.account_error());
            }
        },


        /**
         * Show the person's main postal address on a map. The raw `addresses` vault is
         * readable only by the owner, privileged and memberAdmin (spec 1.19 Phase 4); a plain
         * member's query is denied and getDataOnce swallows it into an empty list, so the
         * action silently did nothing. Everyone else therefore reads the sanitized
         * `address-directory` projection, which carries exactly the member-visible postal data.
         */
        async showOnMap(person?: PersonModel): Promise<void> {
            if (!person) return;
            const parentKey = 'person.' + person.okey;
            const readsVault = readsAddressVault(store.currentUser(), parentKey);
            if (!readsVault) await store.appStore.loadDirectory([parentKey]);
            const postalAddress = readsVault
              ? pickCurrentFavoritePostal(await store.firestoreService.getDataOnce<AddressModel>(AddressCollection, [
                  { key: 'parentKey', operator: '==', value: parentKey },
                  { key: 'addressChannel', operator: '==', value: 'postal' }
                ], 'none'))
              : getDirectoryPostalAddress(store.appStore.getDirectoryEntry(parentKey)?.entries, store.tenantId(), parentKey);
            if (!postalAddress) {
              await showToast(store.toastController, store.i18n.show_no_postal());
              return;
            }
            const addressStr = stringifyPostalAddress(postalAddress, Languages[DefaultLanguage].abbreviation ?? 'de');

            const coordinates = await store.geocodeService.geocodeAddress(addressStr);
            if (!coordinates) {
              await showToast(store.toastController, store.i18n.show_no_location());
              return;
            }
            const modal = await store.modalController.create({
                component: MapViewModal,
                cssClass: ['modal-wide', 'modal-fixed-height'],
                componentProps: {
                title: addressStr,
                center: { lat: coordinates.lat, lng: coordinates.lng, title: addressStr }
                }
            });
            modal.present();
            await modal.onWillDismiss();
        }
    }
  }),

  withHooks({
    onInit(store) {
      patchState(store, { orgId: store.appStore.appConfig().ownerOrgId });
    }
  })
);
