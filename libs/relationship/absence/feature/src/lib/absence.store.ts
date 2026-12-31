import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { signalStore, withComputed, withMethods, withProps } from '@ngrx/signals';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel, AvatarInfo } from '@okr/shared-models';
import { confirm, resourceParams, showToast } from '@okr/shared-util-angular';
import { escapeHtml, getAvatarInfoForCurrentUser } from '@okr/shared-util-core';

import { AbsenceService } from '@okr/relationship-absence-data-access';
import { ABSENCE_I18N_KEYS, AbsenceI18n, fillAbsenceText, isOwnAbsence, mayChangeAbsence, newAbsence, sortOwnAbsences } from '@okr/relationship-absence-util';

const NO_ABSENCES: AbsenceModel[] = [];

/**
 * Entering, changing and deleting absences. `own` is a live query, so every change shows up without a reload.
 *
 * Provided in root: callers load it with `loadAbsenceStore()` and `injector.get(…)`. The store opens its modal with
 * `await import()` as well (store↔modal cycle).
 */
export const AbsenceStore = signalStore(
  { providedIn: 'root' },
  withProps(() => ({
    absenceService: inject(AbsenceService),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    alertController: inject(AlertController),
    i18n: inject(I18nService).translateAll(ABSENCE_I18N_KEYS) as AbsenceI18n,
  })),
  withProps((store) => ({
    ownResource: rxResource({
      params: resourceParams(() => ({
        tenantId: store.appStore.tenantId(),
        personKey: store.appStore.currentUser()?.personKey ?? '',
      })),
      stream: ({ params }) => store.absenceService.listOfPerson(params.personKey),
    }),
  })),
  withComputed((store) => ({
    /** the signed-in person's absences: current and future ones by start, then the past ones, newest first */
    own: computed(() => sortOwnAbsences(store.ownResource.value() ?? NO_ABSENCES, store.absenceService.today())),
  })),
  withMethods((store) => ({
    /** the person themself, privileged or memberAdmin */
    mayChange(absence: AbsenceModel): boolean {
      return mayChangeAbsence(absence, store.appStore.currentUser());
    },

    /**
     * Opens the modal, which saves the absence and, for one's own, declines the events of these days when asked.
     * @returns the saved absence, after the events were declined; undefined when nothing was saved, or when the modal
     *          was closed while it was saving: that work goes on without it and reports its result itself
     */
    async openEditor(absence: AbsenceModel, isNew: boolean): Promise<AbsenceModel | undefined> {
      const { AbsenceEditModal } = await import('./absence-edit.modal');
      const modal = await store.modalController.create({
        component: AbsenceEditModal,
        componentProps: { absence, isNew, canDecline: isOwnAbsence(absence, store.appStore.currentUser()) },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<AbsenceModel>();
      return role === 'confirm' ? data : undefined;
    },
  })),
  withMethods((store) => ({
    /** Enters an absence for `person`, by default the signed-in one; for somebody else only with `mayChange`. */
    async add(person?: AvatarInfo): Promise<void> {
      const currentUser = store.appStore.currentUser();
      if (!currentUser?.personKey) return;
      const away = person ?? getAvatarInfoForCurrentUser(currentUser);
      if (!away?.key) return;
      const absence = newAbsence(store.appStore.tenantId(), away, currentUser.personKey, store.absenceService.today());
      if (!store.mayChange(absence)) return;
      await store.openEditor(absence, true);
    },

    async edit(absence: AbsenceModel): Promise<void> {
      if (!store.mayChange(absence)) return;
      await store.openEditor(absence, false);
    },

    /** Asks first. Events that were declined stay declined. */
    async remove(absence: AbsenceModel): Promise<void> {
      if (!store.mayChange(absence)) return;
      const i18n = store.i18n;
      const question = isOwnAbsence(absence, store.appStore.currentUser()) ? i18n.delete_confirm() : i18n.delete_confirm_person();
      // Ionic renders alert messages as HTML, and the name comes from Firestore
      if (!await confirm(store.alertController, escapeHtml(fillAbsenceText(question, absence)), i18n.delete(), i18n.cancel(), true)) return;
      // offline, Firestore would keep the write waiting and never answer
      if (navigator.onLine === false) {
        await showToast(store.toastController, i18n.save_offline());
        return;
      }
      if (!await store.absenceService.delete(absence, i18n.delete_error())) return; // the service has shown delete_error
      await showToast(store.toastController, i18n.delete_conf());
    },
  })),
);
