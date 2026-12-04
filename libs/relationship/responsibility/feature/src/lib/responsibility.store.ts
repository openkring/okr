import { computed, inject, Injector, runInInjectionContext } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Observable } from 'rxjs';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AppStore, MultiSelectModal, PersonSelectModal, PersonSelectResult } from '@okr/shared-feature';
import { confirm, showToast } from '@okr/shared-util-angular';
import { CategoryListModel, MailAliasModel, PersonModel, ResponsibilityModel } from '@okr/shared-models';
import { DateFormat, debugListLoaded, getTodayStr, hasRole, isPerson, isValidAt, nameMatches } from '@okr/shared-util-core';
import { END_FUTURE_DATE_STR } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';

import { ResponsibilityService } from '@okr/relationship-responsibility-data-access';
import { isResponsibility, RESPONSIBILITY_I18N_KEYS, ResponsibilityI18n } from '@okr/relationship-responsibility-util';
import { officeVaultOffered } from '@okr/security-vault-util';
import { FeatureStore } from '@okr/tenant-feature';

/** person key of the responsible holder; '' for a group or no holder */
const holderOf = (r: ResponsibilityModel): string => (r.responsibleAvatar?.modelType === 'person' ? r.responsibleAvatar.key ?? '' : '');

export type ResponsibilityState = {
  listId: string;          // 'k_key', 'r_responsibleKey', 'all'
  key: string | undefined;
  responsibleId: string | undefined;
  showOnlyCurrent: boolean;
  searchTerm: string;
};

const initialState: ResponsibilityState = {
  listId: 'all',
  key: undefined,
  responsibleId: undefined,
  showOnlyCurrent: true,
  searchTerm: '',
};

export const ResponsibilityStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    responsibilityService: inject(ResponsibilityService),
    alertController: inject(AlertController),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    i18nService: inject(I18nService),
    featureStore: inject(FeatureStore),
    // the vault feature is imported lazily; its helpers need an injection context (spec 1.196, Task 14)
    injector: inject(Injector),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(RESPONSIBILITY_I18N_KEYS),

    allResponsibilitiesResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: ({ params }) =>
        store.responsibilityService.list().pipe(
          debugListLoaded('ResponsibilityStore.allResponsibilities', params.currentUser)
        ),
    }),
  })),

  withComputed((state) => ({
    allResponsibilities: computed(() => state.allResponsibilitiesResource.value() ?? []),
    currentResponsibilities: computed(() =>
      (state.allResponsibilitiesResource.value() ?? []).filter(r => isValidAt(r.validFrom, r.validTo))
    ),
    responsibilities: computed(() =>
      state.showOnlyCurrent()
        ? (state.allResponsibilitiesResource.value() ?? []).filter(r => isValidAt(r.validFrom, r.validTo))
        : (state.allResponsibilitiesResource.value() ?? [])
    ),
    isLoading: computed(() => state.allResponsibilitiesResource.isLoading()),
    tenantId: computed(() => state.appStore.tenantId()),
    currentUser: computed(() => state.appStore.currentUser()),
  })),

  withComputed((state) => ({
    filteredResponsibilities: computed(() => {
      let filtered = state.responsibilities();
      const listId = state.listId();

      if (listId && listId !== 'all') {
        const prefix = listId.substring(0, 2);
        const value = listId.substring(2);
        switch (prefix) {
          case 'k_':
            filtered = filtered.filter(r => r.okey === value);
            break;
          case 'r_':
            filtered = filtered.filter(r => r.responsibleAvatar?.key === value || r.delegateAvatar?.key === value);
            break;
        }
      }

      return filtered.filter(r =>
        nameMatches(r.index, state.searchTerm())
      );
    }),
  })),

  withMethods((store) => ({
    reload() {
      store.allResponsibilitiesResource.reload();
    },

    setListId(listId: string) {
      patchState(store, { listId });
      this.reload();
    },

    setShowMode(showOnlyCurrent: boolean) {
      patchState(store, { showOnlyCurrent });
    },

    setSearchTerm(searchTerm: string) {
      patchState(store, { searchTerm });
    },

    getLocale(): string {
      return store.appStore.appConfig().locale;
    },

    /** Live state of the managed alias of one responsibility; `undefined` until the function wrote a row. */
    mailAlias(okey: string): Observable<MailAliasModel | undefined> {
      return store.responsibilityService.readMailAlias(okey);
    },

    /** Addresses already used as managed alias by the tenant's OTHER responsibilities (lower-cased). */
    takenAddresses(okey: string): string[] {
      return store.allResponsibilities()
        .filter(r => r.hasManagedAlias && !r.isArchived && r.okey !== okey && !!r.email)
        .map(r => r.email.trim().toLowerCase());
    },

    async resendConfirmation(okey: string): Promise<void> {
      try {
        const resent = await store.responsibilityService.resendMailAliasConfirmation(okey);
        await showToast(store.toastController, resent === 0 ? store.i18n.alias_resend_none() : store.i18n.alias_resend_conf());
      } catch (error) {
        console.error('ResponsibilityStore.resendConfirmation: ', error);
        await showToast(store.toastController, store.i18n.alias_resend_error());
      }
    },

    async add(readOnly = true): Promise<void> {
      if (readOnly) return;
      const r = new ResponsibilityModel(store.tenantId());
      await this.edit(r, true);
    },

    async edit(responsibility: ResponsibilityModel, isNew = false): Promise<void> {
      const { ResponsibilityEditModal } = await import('./responsibility-edit.modal');
      const modal = await store.modalController.create({
        component: ResponsibilityEditModal,
        componentProps: {
          responsibility,
          currentUser: store.currentUser(),
          locale: this.getLocale(),
          isNew
        },
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data) {
        if (isResponsibility(data, store.tenantId())) {
          if (isNew) {
          // okey is user-defined. Therefore, we need to check for duplicates when creating a new responsibility.
            const existingResp = store.allResponsibilities()?.find((r: ResponsibilityModel) => r.okey === data.okey);
            if (existingResp) {
              const alert = await store.alertController.create({
                header: store.i18n.update_header(),
                message: store.i18n.update_message1() + data.okey + store.i18n.update_message2(),
                buttons: [store.i18n.ok()]
              });
              await alert.present();
              return;
            }
            data.validTo = END_FUTURE_DATE_STR;
            await store.responsibilityService.create(data, store.currentUser());
          } else {
            await store.responsibilityService.update(data, store.currentUser());
            if (holderOf(responsibility) !== holderOf(data)) void this.offerVaultHandover(responsibility, data);
          }
          this.reload();
        }
      }
    },

    /**
     * R4 (§6.4): after a change of the responsible holder, points the outgoing holder to the office vault
     * so they confirm their successor. Loads the vault feature only when the vault block is enabled.
     */
    async offerVaultHandover(before: ResponsibilityModel, after: ResponsibilityModel): Promise<void> {
      if (!store.featureStore.isEnabled()('vault')) return;
      try {
        const m = await import('@okr/security-vault-feature');
        await runInInjectionContext(store.injector, () => m.offerVaultHandover(before, after));
      } catch {
        // a hint only: the office change itself is saved already
      }
    },

    /** «Tresor» on an office (spec 1.196 §6.1): shown to its holders and to admins, when the vault block is enabled. */
    vaultOffered(r: ResponsibilityModel): boolean {
      if (!store.featureStore.isEnabled()('vault')) return false;
      const user = store.currentUser();
      return officeVaultOffered(r, user?.personKey ?? '', hasRole('admin', user), getTodayStr(DateFormat.StoreDate));
    },

    /** Opens the office vault, or offers to create it (R25(7)); the vault feature is loaded on the tap. */
    async openVault(r: ResponsibilityModel): Promise<void> {
      // a failed chunk load (offline, stale deployment) must not become an unhandled rejection
      let m: typeof import('@okr/security-vault-feature');
      try {
        m = await import('@okr/security-vault-feature');
      } catch (error) {
        console.error('ResponsibilityStore.openVault: ', error);
        await showToast(store.toastController, store.i18n.vault_load_error());
        return;
      }
      await runInInjectionContext(store.injector, () => m.openOfficeVault(r));
    },

    async delete(responsibility?: ResponsibilityModel, readOnly = true): Promise<void> {
      if (!responsibility || readOnly) return;
      const result = await confirm(store.alertController, store.i18n.delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
      if (result === true) {
        await store.responsibilityService.delete(responsibility, store.appStore.currentUser());
        this.reload();
      }
    },

    async selectPerson(): Promise<PersonModel | undefined> {
      const modal = await store.modalController.create({
        component: PersonSelectModal,
        cssClass: ['modal-narrow', 'modal-fixed-height'],
        componentProps: { 
          selectedTag: '', 
          currentUser: store.currentUser()
        },
      });
      modal.present();
      const { data: result, role } = await modal.onWillDismiss<PersonSelectResult>();
      const data = result?.kind === 'predefined' ? result.person : undefined;
      if (role === 'confirm' && data && isPerson(data, store.tenantId())) return data;
      return undefined;
    },

    async selectParent(): Promise<string | undefined> {
      const modal = await store.modalController.create({
        component: MultiSelectModal,
        cssClass: ['modal-narrow', 'modal-fixed-height'],
        componentProps: { 
          contents: 'org,group',
          selectedTag: '',
          currentUser: store.currentUser()
        },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss();
      if (role !== 'confirm' || !data) return undefined;
      return data as string;
    },

    /******************************* other *************************************** */
    async export(type: string): Promise<void> {
      console.log(`ResponsibilityStore.export(${type}) is not yet implemented.`);
    },

    getTitleLabel(readOnly: boolean, key: string): string {
      if (readOnly) {
        return store.i18n.view();
      }
      if (key.length > 0) {
        return store.i18n.update();
      } else {
        return store.i18n.create();
      }
    }
  }))
);
