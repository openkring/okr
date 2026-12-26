import { Injector } from '@angular/core';
import { ModalController, ToastController } from '@ionic/angular';
import { catchError, firstValueFrom, of, timeout } from 'rxjs';

import { TemplateService } from '@okr/content-pdf-template-data-access';
import { footerOptions } from '@okr/content-pdf-template-util';
import { JournalGuestService } from '@okr/travel-journal-data-access';
import { JournalEditModal } from '@okr/travel-journal-ui';
import { JournalFormModel, journalFormOf, journalPatch, JournalView } from '@okr/travel-journal-util';

import { showJournalError } from './journal-errors';
import { JournalStore } from './journal.store';

/** how long the modal waits for the footers: it also opens offline */
const FOOTER_TIMEOUT_MS = 3000;

/** The modal is about to open: a second tap meanwhile must not open another one. */
let opening = false;

/**
 * «Reisetagebuch ändern»: title, subtitle, cover photo and labels in one modal (spec 1.154), and footer, pages and
 * album for guests (spec 1.243). Offered by the journal row's ActionSheet on the list and by the journal page's ⋮ menu
 * (1.234).
 */
export async function editJournal(
  modalController: ModalController, toastController: ToastController, store: InstanceType<typeof JournalStore>, journalKey: string,
  injector: Injector,
): Promise<void> {
  const current = store.journals().find((j) => j.key === journalKey);
  if (!current || opening) return;
  opening = true;
  const modal = await openModal(modalController, store, current, injector).finally(() => { opening = false; });
  const { data, role } = await modal.onWillDismiss<JournalFormModel>();
  if (role !== 'confirm' || !data) return;
  try {
    await store.updateJournal(journalKey, journalPatch(data, current));
  } catch (error) {
    await showJournalError(toastController, store.i18n, error);
  }
}

async function openModal(
  modalController: ModalController, store: InstanceType<typeof JournalStore>, current: JournalView, injector: Injector,
): Promise<HTMLIonModalElement> {
  const covers = store.coverChoices(current.key);
  const guestService = injector.get(JournalGuestService);
  const templates = await firstValueFrom(injector.get(TemplateService).listFooters().pipe(
    timeout({ first: FOOTER_TIMEOUT_MS }), catchError(() => of([])),
  ));
  const modal = await modalController.create({
    component: JournalEditModal,
    componentProps: {
      journal: journalFormOf(current),
      covers,
      footers: footerOptions(templates, store.appStore.tenantId()),
      appOrigins: store.appStore.appLinkOrigins(),
      checkPages: (urls: string[]) => guestService.checkPages(current.key, urls),
    },
  });
  await modal.present();
  return modal;
}
