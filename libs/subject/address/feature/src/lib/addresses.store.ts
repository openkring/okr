import { computed, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ModalController, Platform, ToastController } from '@ionic/angular';
import { captureException } from '@sentry/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { map, of } from 'rxjs';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { FirestoreService } from '@okr/shared-data-access';
import { FILE_SOURCE_PICKER, STORAGE, activeFirebaseApp } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { AddressCollection, AddressDirectoryCollection, AddressDirectoryModel, AddressModel, AddressModelName, CategoryListModel, DbQuery, DefaultLanguage, DocumentModel, getAddressDirectoryKey, isSensitiveScalarChannel, OrgModel, PersonModel, TaskModel } from '@okr/shared-models';
import { AlertService, downloadToBrowser, lazyService, showToast } from '@okr/shared-util-angular';
import { chipMatches, DateFormat, defaultItemName, getAvatarInfoForCurrentUser, getModelAndKey, getSystemQuery, getTodayStr, hasRole, nameMatches, pickCurrentFavoritePostal, residenceStatus, sanitizeFileName, warn } from '@okr/shared-util-core';
import { Languages } from '@okr/shared-categories';
import { MapViewModal } from '@okr/shared-ui';

import { UploadService } from '@okr/avatar-data-access';
import { DocumentService } from '@okr/content-document-data-access';
import { FolderService } from '@okr/content-folder-data-access';

import { AddressService, GeocodingService } from '@okr/subject-address-data-access';
import { TaskService } from '@okr/project-task-data-access';
import { ADDRESSES_I18N_KEYS, browseUrl, canExtractFromWeb, canWritePostal, copyAddress, directoryEntryToAddress, getWebUrl, hiddenInAccordion, isAddress, loginEmailDivergence, openExternalUrl, POSTAL_MOVE_ERROR_I18N, PostalMoveMode, postalMoveErrorKind, readsAddressVault, shouldBecomeFavorite, stringifyPostalAddress, SubjectChange } from '@okr/subject-address-util';

import { AddressEditModal } from './address-edit.modal';
import { reportPostalFailure } from './report-postal-failure';
import { DEFAULT_ADDRESS_CHANNEL, DEFAULT_ADDRESS_USAGE, DEFAULT_MIMETYPES } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';

export type AddressState = {
  parentKey: string;

  // filters
  searchTerm: string;
  selectedTag: string;
  selectedChannel: string;
  orderByParam: string;
  showArchived: boolean;
};

export const initialState: AddressState = {
  parentKey: '',

  // filters
  searchTerm: '',
  selectedTag: '',
  selectedChannel: '',
  orderByParam: 'addressChannel',
  showArchived: false
};

export const AddressStore = signalStore(
  withState(initialState),
  withProps(() => ({
    addressService: inject(AddressService),
    router: inject(Router),
    webExtractService: lazyService(inject(Injector), () => import('@okr/web-extract-feature').then(m => m.WebExtractService)),
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    toastController: inject(ToastController),
    geocodeService: inject(GeocodingService),
    platform: inject(Platform),
    uploadService: inject(UploadService),
    filePicker: inject(FILE_SOURCE_PICKER, { optional: true }),
    documentService: inject(DocumentService),
    folderService: inject(FolderService),
    taskService: inject(TaskService),
    i18n: inject(I18nService).translateAll(ADDRESSES_I18N_KEYS),
    storage: inject(STORAGE),
    qrBillFn: httpsCallable<{ tenantId: string; addressOkey: string; data: Record<string, unknown> }, { storagePath: string }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'),
      'generateQrBill'
    )
  })),
  withProps((store) => ({
    addressesResource: rxResource({
      params: () => ({
        parentKey: store.parentKey(),
        orderByParam: store.orderByParam(),
        showArchived: store.showArchived(),
        currentUser: store.appStore.currentUser(),
        tenantId: store.appStore.tenantId(),
      }),
      stream: ({params}) => {
        if (!params.parentKey?.length) return of([]);
        // Gate on the LOADED UserModel (and tenantId) before touching Firestore — same
        // rationale as the AppStore resources: firing while currentUser is still
        // resolving picks the WRONG tier below (readsAddressVault sees `undefined` and
        // falls to the directory branch), so the cold load subscribes to one listener
        // and then immediately tears it down and opens another when currentUser lands.
        // That attach/detach churn on a single watch stream is what tripped the
        // Firestore target-management race (SCS-1S: assertion ca9, ve:-1).
        if (!params.currentUser || !params.tenantId) return of([]);
        // Tiered source (spec 1.19 Phase 4 §A4): after the Phase 4 rules flip the raw
        // addresses collection is readable by the owner, privileged, and memberAdmin
        // (D-P4-1 as amended 2026-07-27 — memberAdmin maintains member contact data,
        // so a read-only projection would break that job); plain members stream the
        // address-directory projection and see exactly the registered-visible
        // entries. 'all' stays raw — that list route is admin-guarded.
        if (readsAddressVault(params.currentUser, params.parentKey)) {
          // showArchived drops the isArchived clause instead of adding a second query:
          // Firestore cannot OR the two, and 'archived too' is a superset of 'active only'.
          const dbQuery: DbQuery[] = params.showArchived
            ? [{ key: 'tenants', operator: 'array-contains', value: params.tenantId }]
            : getSystemQuery(params.tenantId);
          if (params.parentKey !== 'all') { // for all we do not restrict the result set
            dbQuery.push({ key: 'parentKey', operator: '==', value: params.parentKey });
          }
          return store.appStore.firestoreService.searchData<AddressModel>(AddressCollection, dbQuery, params.orderByParam, 'asc');
        }
        const directoryKey = getAddressDirectoryKey(params.tenantId, params.parentKey);
        return store.appStore.firestoreService.readModel<AddressDirectoryModel>(AddressDirectoryCollection, directoryKey).pipe(
          map((directory) => (directory?.entries ?? []).map((entry) =>
            directoryEntryToAddress(entry, params.tenantId, params.parentKey)))
        );
      }
    }),
  })),

  withComputed((store) => {
    // Exclude the sensitive scalar channels (ssn/dob) from the contact UI — they
    // share the person's parentKey but are not contact channels (spec 1.19).
    const contactAddresses = computed(() =>
      store.addressesResource.value()?.filter((a: AddressModel) => !isSensitiveScalarChannel(a.addressChannel))
    );
    // spec 1.164 §6.1: the accordion shows current and announced postal rows; past and archived ones
    // (cancelled moves, removed addresses) belong to the privileged history, not to the member view
    const accordionAddresses = computed(() =>
      contactAddresses()?.filter((a: AddressModel) => !hiddenInAccordion(a, getTodayStr(DateFormat.StoreDate))) ?? []
    );
    return {
      addresses: contactAddresses,
      accordionAddresses,
      postalRows: computed(() => accordionAddresses().filter((a: AddressModel) => a.addressChannel === 'postal')),
      /** owner, privileged or memberAdmin: the only ones the rules and the move callables let write postal rows */
      canWritePostal: computed(() => canWritePostal(store.appStore.currentUser(), store.parentKey())),
      filteredAddresses: computed(() =>
        contactAddresses()?.filter((address: AddressModel) =>
          nameMatches(address.index, store.searchTerm()) &&
          nameMatches(address.addressChannel, store.selectedChannel()) &&
          chipMatches(address.tags, store.selectedTag())
        ) ?? []
      ),
      currentUser: computed(() => store.appStore.currentUser()),
      // reading the projection means seeing exactly one address per channel — the
      // favorite. Marking it with a star would be noise: they are all favorites.
      readsVault: computed(() => readsAddressVault(store.appStore.currentUser(), store.parentKey())),
      currentPerson: computed(() => store.appStore.currentPerson()),
      defaultOrg: computed(() => store.appStore.defaultOrg()),
      tenantId: computed(() => store.appStore.tenantId()),
      imgixBaseUrl: computed(() => store.appStore.env.services.imgixBaseUrl),
      isLoading: computed(() => store.addressesResource.isLoading()),
    };
  }),

  withMethods((store) => {
    return {
      reset() {
        patchState(store, initialState);
      },

      reload() {
        store.addressesResource.reload();
      },
      
      /******************************** getters          ******************************************* */
      getTags(tagName = 'address') {
        return store.appStore.getTags(tagName);
      },

      getChannels(): CategoryListModel {
        return store.appStore.getCategory('address_channel');
      },

      /** The channels a new address may have: without postal rights, postal is not offered at all. */
      getWritableChannels(): CategoryListModel {
        const channels = this.getChannels();
        if (store.canWritePostal()) return channels;
        return { ...channels, items: channels.items.filter((item) => item.name !== 'postal') } as CategoryListModel;
      },

      getUsages(): CategoryListModel {
        return store.appStore.getCategory('address_usage');
      },
    
      /******************************** setters (filter) ******************************************* */
      setParentKey(parentKey: string) {
        patchState(store, { parentKey });
      },

      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      setSelectedChannel(selectedChannel: string) {
        if (selectedChannel === 'all') selectedChannel = '';
        patchState(store, { selectedChannel });
      },

      /**
       * Include soft-deleted (archived) addresses in the list. Admin-only surface:
       * FirestoreService.deleteModel only sets isArchived, so this is the single
       * place in the app where a deleted address is still reachable.
       */
      toggleShowArchived() {
        patchState(store, { showArchived: !store.showArchived() });
      },

      setConfig(parentKey: string, orderByParam: string) {
        patchState(store, { parentKey, orderByParam });
      },

      /******************************* actions *************************************** */
      async add(readOnly = true): Promise<void> {
        if (readOnly) return;
        const newAddress = new AddressModel(store.tenantId());
        newAddress.parentKey = store.parentKey();
        const channels = this.getWritableChannels();
        newAddress.addressChannel = defaultItemName(channels, DEFAULT_ADDRESS_CHANNEL);
        newAddress.addressUsage = defaultItemName(this.getUsages(), store.parentKey().startsWith('org') ? 'work' : DEFAULT_ADDRESS_USAGE);
        await this.edit(newAddress, readOnly, channels);
      },

      /**
       * Shows a modal to edit, view (readOnly = true) or create an address.
       * @param address 
       * @param readOnly 
       */
       async edit(address: AddressModel, readOnly = true, channels?: CategoryListModel): Promise<void> {
        // without postal rights a non-postal row cannot be switched to postal either (spec 1.164 §6.5)
        const addressChannels = channels ?? (readOnly || address.addressChannel === 'postal' ? this.getChannels() : this.getWritableChannels());
        const modal = await store.modalController.create({
        component: AddressEditModal,
        componentProps: {
            address,
            currentUser: store.currentUser(),
            tagModel: 'address',
            addressChannels,
            addressUsages: this.getUsages(),
            tenantId: store.tenantId(),
            readOnly
        }
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data && !readOnly) {
        if (isAddress(data, store.tenantId())) {
            if (!data.okey) {
              // make the person's choice explicit rather than leaving the channel
              // to the projection's fallback (see shouldBecomeFavorite)
              if (shouldBecomeFavorite(data, store.addresses() ?? [])) data.isFavorite = true;
              await store.addressService.create(data, store.currentUser());
            } else {
              await store.addressService.update(data, store.currentUser());
            }
            this.reload();
            store.appStore.watchDirectoryEntry(data.parentKey);
            await this.offerLoginEmailChange(data);
        }
        }
      },

      /**
       * The favorite email is the person's contact address; the login email lives in
       * Firebase Auth and cannot be changed from the client. So when a user changes
       * their OWN favorite email away from the address they log in with — by pointing
       * it at another address OR by un-favoring the login address — ask whether the
       * login should follow and open a task for the admin: no silent divergence, no
       * self-service auth change.
       */
      async offerLoginEmailChange(address: AddressModel): Promise<void> {
        const currentUser = store.currentUser();
        const loginEmail = store.appStore.loginEmail();
        if (!currentUser) return;
        const divergence = loginEmailDivergence(address, currentUser.personKey, loginEmail);
        if (!divergence) return;

        // un-favored: the login address is no longer the favorite, and nothing was
        // promoted in its place — the admin has to pick the new login email.
        const target = divergence === 'changed' ? address.email : store.i18n.login_email_unknown();
        const message = divergence === 'changed' ? store.i18n.login_email_confirm() : store.i18n.login_email_unfavored();
        const confirmed = await store.alertService.confirm(`${message} (${loginEmail} → ${target})`, true);
        if (confirmed !== true) return;

        const task = new TaskModel(store.tenantId());
        task.name = `${store.i18n.login_email_task()}: ${target}`;
        task.notes = `${store.i18n.login_email_notes()}: ${loginEmail} → ${target}`;
        task.author = getAvatarInfoForCurrentUser(currentUser);
        // ponytail: unassigned — tasks are visible to privileged users; assign an admin
        // person here once "who is THE admin" is a lookup rather than a convention.
        await store.taskService.create(task, currentUser);
      },

      async editSubject(parentKey: string): Promise<void> {
        const [modelType, key] = getModelAndKey(parentKey);
        if (modelType === 'org') {
          const org = store.appStore.getOrg(key);
          console.log(org);
        }
        if (modelType === 'person') {
          const person = store.appStore.getPerson(key);
          console.log(person);
        }
        // No-op today: editSubject only looks up and logs the org/person, it does not
        // write. Kept here so the projection refresh is already wired once this method
        // grows an actual edit/write path — do not delete as dead code.
        store.appStore.watchDirectoryEntry(parentKey);
      },

      async export(type: string): Promise<void> {
        console.log(`AddressesAccordionStore.export(${type}) ist not yet implemented`);
      },

      async delete(address?: AddressModel, readOnly = true): Promise<void> {
        if (!address || readOnly) return;
        if (address.addressChannel === 'postal' && !store.canWritePostal()) return;
        const message = address.addressChannel === 'postal' ? store.i18n.move_remove_confirm() : store.i18n.delete_confirm();
        const result = await store.alertService.confirm(message, true);
        if (result === true) {
          await store.addressService.delete(address, store.currentUser());
          this.reload();
          store.appStore.watchDirectoryEntry(address.parentKey);
        }
      },

      /******************************* postal moves (spec 1.164) *************************************** */
      /** «Ich ziehe um» / «Wir ziehen um» / «Umzug erfassen» on the current row. */
      async move(address: AddressModel): Promise<void> {
        await this.openMoveModal('move', address);
      },

      /** «Adresse korrigieren»: relink the same row, dates unchanged. */
      async correct(address: AddressModel): Promise<void> {
        await this.openMoveModal('correct', address);
      },

      /** «Umzug bearbeiten» on an announced row: cancelled and recorded again from the row it closes. */
      async editMove(address: AddressModel): Promise<void> {
        await this.openMoveModal('edit-move', address);
      },

      /** «Umzug absagen»: archives the announced row and reopens the one it would have closed. */
      async cancelMove(address: AddressModel): Promise<void> {
        if (!store.canWritePostal() || residenceStatus(address) !== 'future') return;
        const confirmed = await store.alertService.confirm(store.i18n.move_cancel_confirm(), true);
        if (confirmed !== true) return;
        try {
          await store.addressService.cancelMove(address.okey);
          await showToast(store.toastController, store.i18n.move_cancelled());
        } catch (error) {
          warn(`AddressStore.cancelMove: ${(error as Error)?.message ?? error}`);
          reportPostalFailure('cancel', error);
          await showToast(store.toastController, store.i18n[POSTAL_MOVE_ERROR_I18N[postalMoveErrorKind(error)]]());
        }
        this.reload();
        store.appStore.watchDirectoryEntry(address.parentKey);
      },

      /** «Alle Adressen»: every postal row of the parent incl. past and archived ones; privileged only (spec 1.164 §6.6). */
      async showPostalHistory(): Promise<void> {
        if (!hasRole('privileged', store.appStore.currentUser()) || !store.parentKey()) return;
        const { PostalHistoryModal } = await import('./postal-history.modal');
        const modal = await store.modalController.create({
          component: PostalHistoryModal,
          cssClass: 'modal-wide',
          componentProps: { parentKey: store.parentKey() },
        });
        await modal.present();
        await modal.onWillDismiss();
      },

      async openMoveModal(mode: PostalMoveMode, residence: AddressModel): Promise<void> {
        if (!store.canWritePostal()) return;
        // dynamic: the modal pulls in the move form; most address views never open it
        const { PostalMoveModal } = await import('./postal-move.modal');
        const modal = await store.modalController.create({
          component: PostalMoveModal,
          componentProps: { mode, parentKey: residence.parentKey, residence, rows: store.addresses() ?? [] },
        });
        await modal.present();
        await modal.onWillDismiss();
        // on every close, not only after a save: a failed «Umzug bearbeiten» may have cancelled the announced row
        this.reload();
        store.appStore.watchDirectoryEntry(residence.parentKey);
      },

     /**
      * Copy the address to the Clipboard.
      * @param address 
      */
      async copy(address: AddressModel): Promise<void> {
        // Called fire-and-forget from the ActionSheet tap handler: the clipboard write must start
        // synchronously inside the gesture, so nothing may be awaited before copyAddress.
        try {
          await copyAddress(store.toastController, address, Languages[DefaultLanguage].abbreviation ?? 'de', store.i18n.copy_conf());
        } catch (ex) {
          warn(`AddressesStore.copy: clipboard write failed: ${ex}`);
        }
      },

      async sendEmail(email: string): Promise<void> {
        return await browseUrl(`mailto:${email}`);
      },
      
      async call(phone: string): Promise<void> {
        return await browseUrl(`tel:${phone}`);
      },

      async showPostalAddress(address: AddressModel): Promise<void> {
        return await this.show(address);
      },

      /**
       * Generates a Swiss QR bill PDF via Cloud Function, uploads it to Storage,
       * creates a DocumentModel and updates address.url with the download URL.
       * Creditor = parent org/person of the address.
       * Debtor = defaultOrg when parent != defaultOrg, else currentPerson.
       */
      async generateQrEzs(address: AddressModel): Promise<void> {
        const { getDownloadURL, ref } = await import('firebase/storage');
        const storage = await store.storage();
        const tenantId = store.tenantId();
        const [parentModelType, parentKey] = getModelAndKey(address.parentKey);

        const fetchPostal = async (pk: string): Promise<AddressModel | undefined> => {
          const dbQuery = getSystemQuery(tenantId);
          dbQuery.push({ key: 'parentKey', operator: '==', value: pk });
          dbQuery.push({ key: 'addressChannel', operator: '==', value: 'postal' });
          const addrs = await store.firestoreService.getDataOnce<AddressModel>(AddressCollection, dbQuery, 'none');
          return pickCurrentFavoritePostal(addrs);  // the current residence, never a past/future row (spec 1.164 §7.3)
        };

        // Resolve creditor from parent
        let creditorName = '';
        let creditorZip = '';
        const creditorPostal = await fetchPostal(address.parentKey);
        if (parentModelType === 'org') {
          const org = store.appStore.getOrg(parentKey) as OrgModel | undefined;
          creditorName = org?.name ?? '';
          creditorZip = org?.favZipCode ?? creditorPostal?.zipCode ?? '';
        } else if (parentModelType === 'person') {
          const person = store.appStore.getPerson(parentKey) as PersonModel | undefined;
          creditorName = person ? `${person.firstName} ${person.lastName}` : '';
          creditorZip = person?.favZipCode ?? creditorPostal?.zipCode ?? '';
        }
        const creditorStreet = creditorPostal?.streetName ?? '';
        const creditorStreetNumber = creditorPostal?.streetNumber ?? '';
        const creditorCity = creditorPostal?.city ?? '';
        const creditorCountry = creditorPostal?.countryCode || 'CH';

        // Resolve debtor: defaultOrg when parent != defaultOrg, else currentPerson
        const defaultOrg = store.defaultOrg() as OrgModel | undefined;
        const isCreditorDefaultOrg = parentModelType === 'org' && parentKey === defaultOrg?.okey;
        let debtorName = '';
        let debtorZip = '';
        let debtorPostal: AddressModel | undefined;
        if (isCreditorDefaultOrg) {
          const person = store.currentPerson() as PersonModel | undefined;
          debtorName = person ? `${person.firstName} ${person.lastName}` : '';
          debtorZip = person?.favZipCode ?? '';
          if (person?.okey) debtorPostal = await fetchPostal('person.' + person.okey);
        } else {
          debtorName = defaultOrg?.name ?? '';
          debtorZip = defaultOrg?.favZipCode ?? '';
          if (defaultOrg?.okey) debtorPostal = await fetchPostal('org.' + defaultOrg.okey);
        }
        const debtorStreet = debtorPostal?.streetName ?? '';
        const debtorStreetNumber = debtorPostal?.streetNumber ?? '';
        const debtorCity = debtorPostal?.city ?? '';
        const debtorCountry = debtorPostal?.countryCode || 'CH';

        const data: Record<string, unknown> = {
          currency: store.i18n.currency(),
          creditor: {
            // The CF resolves the iban server-side from the stored bankaccount
            // address (spec 1.19 Phase 3); the client no longer sends it.
            account: '',
            name: creditorName,
            address: `${creditorStreet} ${creditorStreetNumber}`,
            city: creditorCity,
            zip: creditorZip,
            country: creditorCountry,
          },
          debtor: {
            name: debtorName,
            address: `${debtorStreet} ${debtorStreetNumber}`,
            city: debtorCity,
            zip: debtorZip,
            country: debtorCountry,
          },
        };

        // The function reads the address on the server: a row saved a moment ago may not be there yet (KRING-1P).
        if (!await store.firestoreService.waitForWrites()) {
          store.alertService.error(store.i18n.generate_pending());
          return;
        }

        let storagePath: string;
        let url: string;
        try {
          const result = await store.qrBillFn({ tenantId, addressOkey: address.okey, data });
          storagePath = result.data.storagePath;
          // Get download URL via client SDK
          url = await getDownloadURL(ref(storage, storagePath));
        } catch (ex) {
          captureException(ex);
          store.alertService.error(store.i18n.generate_error());
          return;
        }

        // Ensure 'ezs' folder exists, then link document to it
        const ezsKey = 'ezs';
        await store.folderService.ensureGroupFolder(ezsKey, 'EZS', tenantId, store.currentUser());

        // Create and save DocumentModel
        const doc = new DocumentModel(tenantId);
        doc.fullPath = storagePath;
        doc.mimeType = 'application/pdf';
        doc.url = url;
        doc.title = store.i18n.qrinvoice() + ' ' + creditorName;
        doc.folderKeys = [ezsKey];
        // Only '@tag.ezs', not extractTagsFromStoragePath: any tag missing from the tenant's `document`
        // tag definition makes tagValidations invalidate the WHOLE edit form (the document can then never be saved).
        doc.tags = '@tag.ezs';
        await store.documentService.create(doc, store.currentUser());

        // Update address with the new URL
        address.url = url;
        await store.addressService.update(address, store.currentUser());
        this.reload();
      },

      async openUrl(address: AddressModel): Promise<void> {
        await this.use(address);
      },

      /** Whether «Daten extrahieren» is offered on this address. */
      canExtractWeb(address: AddressModel): boolean {
        return canExtractFromWeb(address, store.currentUser(), store.appStore.appConfig()?.integrations);
      },

      /** Reads the website, lets the user choose and saves the choice (spec 1.230). Loaded on the first click only. */
      async extractWeb(address: AddressModel): Promise<SubjectChange> {
        const webExtractService = await store.webExtractService();
        const change = await webExtractService.run(address, store.appStore.tenantId(), store.currentUser());
        this.reload();
        // both lists are loaded once: without this a dialog opened next would start from the old record
        store.appStore.reloadPersons();
        store.appStore.reloadOrgs();
        return change;
      },

      /**
       * Open a web/social link. Synchronous on purpose: it must run inside the ActionSheet button's
       * user-gesture handler, otherwise Safari blocks window.open (popup blocker) after the overlay
       * dismisses. Do NOT route this through openUrl/use (those run after onDidDismiss).
       */
      openWeb(address: AddressModel): void {
        const url = getWebUrl(address);
        if (url) openExternalUrl(url);
      },

      /**
       * Open the file stored on an address (the generated QR-bill PDF of a bankaccount address,
       * the uploaded TWINT image). Synchronous on purpose, for the same reason as openWeb:
       * on iOS/iPadOS Safari window.open is blocked once the ActionSheet has dismissed, so this
       * must run inside the button's user-gesture handler and NOT after onDidDismiss.
       */
      openAddressFile(address: AddressModel): void {
        if (address.url) openExternalUrl(address.url);
      },

      /***************************  use an address *************************** */
      /**
       * Use an address, e.g. browse to a web address or call a phone number.
       * @param address 
       */
      async use(address: AddressModel): Promise<void> {
        switch(address.addressChannel) {
          case 'email':  return browseUrl(`mailto:${address.email}`, '');
          case 'phone':  return browseUrl(`tel:${address.phone}`, '');
          case 'postal': return await this.show(address);
          case 'web': return browseUrl(address.url.startsWith('https://') ? address.url : 'https://' + address.url);
          case 'twitter': return browseUrl(address.url, 'https://twitter.com/');
          case 'xing': return browseUrl(address.url, 'https://www.xing.com/profile/');
          case 'facebook': return browseUrl(address.url, 'https://www.facebook.com/');
          case 'linkedin': return browseUrl(address.url, 'https://www.linkedin.com/in/');
          case 'instagram': return browseUrl(address.url, 'https://www.instagram.com/');
          case 'bankaccount': return await downloadToBrowser(store.toastController, address.url);
          default: warn('AddressesAccordionStore.use: unsupported address channel ' + address.addressChannel + ' for address ' + address.parentKey + '/' + address.okey);
        }
      },

      async show(address: AddressModel): Promise<void> {
        const addressStr = stringifyPostalAddress(address, Languages[DefaultLanguage].abbreviation ?? 'de');
        if (!addressStr) return;
        const coordinates = await store.geocodeService.geocodeAddress(addressStr);
        if (!coordinates) return;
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
      },

      /**
       * Attach a file (e.g. a Twint QR code) to the address: its url is stored on the address.
       * Files only, never a stored document: the address keeps its own copy under
       * tenant/<t>/address/, so archiving a document elsewhere can never break its url.
       */
      async uploadFile(address?: AddressModel): Promise<string | undefined> {
        if (!address) return undefined;
        const tid = store.tenantId();
        const path = 'tenant/' + tid + '/' + AddressModelName;
        let url: string | undefined;
        if (store.filePicker) {
          const file = (await store.filePicker.pickFiles({ preset: 'document', multiple: false }))[0];
          if (file) {
            url = await store.uploadService.uploadFile(file, `${path}/${sanitizeFileName(file.name)}`, `Uploading ${file.name}`);
          }
        } else {
          url = (await store.uploadService.uploadAndCreateDocument(tid, DEFAULT_MIMETYPES, path))?.url;
        }

        // Update address with the new URL
        if (!url) return undefined;
        address.url = url;
        await store.addressService.update(address, store.currentUser());
        this.reload();
        return url;
      }
    }
  })
);
