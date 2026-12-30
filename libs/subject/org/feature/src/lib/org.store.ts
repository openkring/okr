import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AvatarService } from '@okr/avatar-data-access';
import { openDateAnalysis } from '@okr/avatar-ui';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { AddressModel, CategoryListModel, OrgCollection, OrgModel, OrgModelName } from '@okr/shared-models';
import { AlertService, AppNavigationService, copyToClipboardWithConfirmation } from '@okr/shared-util-angular';
import { chipMatches, debugItemLoaded, debugListLoaded, getSystemQuery, hasRole, isOrg, nameMatches } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { AddressService } from '@okr/subject-address-data-access';
import { OrgService } from '@okr/subject-org-data-access';
import { convertFormToNewOrg, convertNewOrgFormToEmailAddress, convertNewOrgFormToPhoneAddress, convertNewOrgFormToPostalAddress, convertNewOrgFormToWebAddress, orgDateCandidates, OrgNewFormModel, ORG_I18N_KEYS } from '@okr/subject-org-util';
import { VcardExportService } from '@okr/vcard-feature';
import { openBulkEmailFlow, toOrgVersandRecipients } from '@okr/content-pdf-template-feature';


export type OrgState = {
  orgKey: string;

  // filter
  searchTerm: string;
  selectedTag: string;
  selectedType: string;
};
export const initialState: OrgState = {
  orgKey: '',

  // filter
  searchTerm: '',
  selectedTag: '',
  selectedType: 'all',
};

export const OrgStore = signalStore(
  withState(initialState),
  withProps(() => ({
    orgService: inject(OrgService),
    addressService: inject(AddressService),
    avatarService: inject(AvatarService),
    appNavigationService: inject(AppNavigationService),
    router: inject(Router),
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    toastController: inject(ToastController),
    vcardExportService: inject(VcardExportService),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(ORG_I18N_KEYS),

    orgsResource: rxResource({
      stream: () => {
        return store.firestoreService.searchData<OrgModel>(OrgCollection, getSystemQuery(store.appStore.tenantId()), 'name', 'asc').pipe(
        debugListLoaded<OrgModel>('OrgStore.orgs', store.appStore.currentUser())
        )
      }
    }),
    orgResource: rxResource({
      params: () => ({
        orgKey: store.orgKey()
      }),
      stream: ({params}) => {
        return store.orgService.read(params.orgKey).pipe(
          debugItemLoaded('OrgStore.org', store.appStore.currentUser())
        );
      }
    }),
  })),

  withComputed((state) => ({
    // orgs
    orgs: computed(() => {
      return state.orgsResource.value();
    }),
    orgsCount: computed(() => state.orgsResource.value()?.length ?? 0),
    filteredOrgs: computed(() =>
      state.orgsResource.value()?.filter((org: OrgModel) =>
        nameMatches(org.index, state.searchTerm()) &&
        nameMatches(org.type, state.selectedType()) &&
        chipMatches(org.tags, state.selectedTag())
      ) ?? []
    ),

    // org
    org: computed(() => state.orgResource.value()),
    defaultResource : computed(() => state.appStore.defaultResource()),

    // other
    isLoading: computed(() => state.orgsResource.isLoading() || state.orgResource.isLoading()),
    privacySettings: computed(() => state.appStore.privacySettings()),
    currentUser: computed(() => state.appStore.currentUser()),
    tenantId: computed(() => state.appStore.tenantId()),
    tags: computed(() => state.appStore.getTags('org')),
    types: computed(() => state.appStore.getCategory('org_type')),
  })),
  withMethods((store) => ({
    reset() {
      patchState(store, initialState);
    },
    reload() {
      store.orgsResource.reload();
      store.orgResource.reload();
    },
    printState() {
      console.log('------------------------------------');
      console.log('OrgStore state:');
      console.log('  searchTerm: ' + store.searchTerm());
      console.log('  selectedTag: ' + store.selectedTag());
      console.log('  selectedOrgType: ' + store.selectedType());
      console.log('  orgs: ' + JSON.stringify(store.orgs()));
      console.log('  orgsCount: ' + store.orgsCount());
      console.log('  filteredOrgs: ' + JSON.stringify(store.filteredOrgs()));
      console.log('  currentUser: ' + JSON.stringify(store.currentUser()));
      console.log('  tenantId: ' + store.tenantId());
      console.log('------------------------------------');
    },

    /******************************** setters (filter) ******************************************* */
    setSearchTerm(searchTerm: string) {
      patchState(store, { searchTerm });
    },
    setSelectedType(selectedType: string) {
      patchState(store, { selectedType });
    },
    setSelectedTag(selectedTag: string) {
      patchState(store, { selectedTag });
    },
    setOrgKey(orgKey: string): void {
      patchState(store, { orgKey });
    },

    /******************************** actions ******************************************* */
    async export(type: string): Promise<void> {
      console.log(`OrgStore.export(${type}) is not yet implemented.`);
    },

    /**
     * Export a single organization as a vCard (.vcf), scoped by the caller's role
     * (spec 17). Routes through the VcardExportService → vcardExport callable.
     */
    async exportVcard(org: OrgModel): Promise<void> {
      await store.vcardExportService.exportSingle(
        { okey: org.okey, displayName: org.name },
        'org',
        store.currentUser()?.roles,
        store.tenantId()
      );
    },

    async add(readOnly = true): Promise<void> {
      if (readOnly) return;
      const { OrgNewModal } = await import('./org-new.modal');
      const modal = await store.modalController.create({
        component: OrgNewModal,
        componentProps: {
          currentUser: store.currentUser(),
          tagModel: 'org',
          types: store.types(),
        }
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data && !readOnly) {
        const org = data as OrgNewFormModel;
        const key = `org.${await store.orgService.create(convertFormToNewOrg(org, store.tenantId()), store.currentUser())}`;
        if ((org.email ?? '').length > 0) {
          this.saveAddress(convertNewOrgFormToEmailAddress(org, store.tenantId()), key);
        }
        if ((org.phone ?? '').length > 0) {
          this.saveAddress(convertNewOrgFormToPhoneAddress(org, store.tenantId()), key);
        }
        if ((org.url ?? '').length > 0) {
          this.saveAddress(convertNewOrgFormToWebAddress(org, store.tenantId()), key);
        }
        if ((org.city ?? '').length > 0) {
          this.saveAddress(convertNewOrgFormToPostalAddress(org, store.tenantId()), key);
        }
        store.appStore.reloadOrgs();   // the org selects read the once-loaded AppStore cache
      }
      store.orgsResource.reload();
    },

    saveAddress(address: AddressModel, orgKey: string): void {
      address.parentKey = orgKey;
      store.addressService.create(address, store.currentUser());
    },

    async edit(org: OrgModel, readOnly = true): Promise<void> {
      const { OrgEditModal } = await import('./org-edit.modal');
      const modal = await store.modalController.create({
        component: OrgEditModal,
        componentProps: {
          org,
          currentUser: store.currentUser(),
          resource: store.defaultResource(),
          tagModel: 'org',
          tenantId: store.tenantId(),
          types: store.types(),
          readOnly
        }
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data && !readOnly) {
        if (isOrg(data, store.tenantId())) {
          if (data.okey?.length === 0) {
            await store.orgService.create(data, store.currentUser());
          } else {
            await store.orgService.update(data, store.currentUser());
          }
          this.reload();
          store.appStore.reloadOrgs();
        }
      }
    },

    async save(org: OrgModel): Promise<void> {
      await (!org.okey ?
        store.orgService.create(org, store.currentUser()) :
        store.orgService.update(org, store.currentUser()));
      store.appStore.reloadOrgs();
    },

    async saveAvatar(photo: File, okey: string): Promise<void> {
      if (!okey) return;
      await store.avatarService.saveAvatarPhoto(photo, okey, store.appStore.env.tenantId, OrgModelName);
      store.orgResource.reload();
    },

    async delete(org?: OrgModel, readOnly = true): Promise<void> {
      if (!org || readOnly) return;
      const result = await store.alertService.confirm(store.i18n.delete_confirm(), true);
      if (result === true) {
        await store.orgService.delete(org, store.currentUser());
        this.reload();
        store.appStore.reloadOrgs();
      }
    },

    /** «Datumsanalyse»: the orgs by date of foundation or liquidation. */
    async dateAnalysis(): Promise<void> {
      if (!hasRole('memberAdmin', store.currentUser())) return;
      const orgs = store.orgs() ?? [];
      await openDateAnalysis(store.modalController, 'org', [
        {
          key: 'foundation',
          label: store.i18n.dateOfFoundation_label(),
          hint: store.i18n.date_analysis_hint_foundation(),
          candidates: orgDateCandidates(orgs, 'foundation'),
        },
        {
          key: 'liquidation',
          label: store.i18n.dateOfLiquidation_label(),
          hint: store.i18n.date_analysis_hint_liquidation(),
          candidates: orgDateCandidates(orgs, 'liquidation'),
        },
      ]);
    },

    async copyEmailAddresses(): Promise<void> {
      // contact data from the address-directory projection (spec 1.19 Phase 4)
      await store.appStore.loadDirectory(store.filteredOrgs().map(org => `org.${org.okey}`));
      const allEmails = store.filteredOrgs().map((org) =>
        store.appStore.getDirectoryEntry(`org.${org.okey}`)?.favEmail);
      const emails = allEmails.filter((e) => e);
      await copyToClipboardWithConfirmation(
        store.toastController,
        emails.toString() ?? '',
        store.i18n.copy_email_conf()
      );
    },

    /**
     * Opens the comm center (spec 1.145) for the currently filtered orgs: each org is a recipient of
     * its own (key `org.<okey>`), reached by email or post — an org has no account, so no In-App.
     */
    async openCommCenter(): Promise<void> {
      await store.appStore.loadDirectory(store.filteredOrgs().map(org => `org.${org.okey}`));
      const recipients = toOrgVersandRecipients(store.filteredOrgs(), (org) => store.appStore.getDirectoryEntry(`org.${org.okey}`)?.favEmail);
      await openBulkEmailFlow({
        modalController: store.modalController,
        firestoreService: store.firestoreService,
        appStore: store.appStore,
        tenantId: store.tenantId(),
      }, recipients);
    },
  }))
);
