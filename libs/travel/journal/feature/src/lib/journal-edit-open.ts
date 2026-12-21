import { ModalController, ToastController } from '@ionic/angular';

import { JournalEditModal } from '@okr/travel-journal-ui';
import { JournalFormModel, journalFormOf, journalPatch } from '@okr/travel-journal-util';

import { showJournalError } from './journal-errors';
import { JournalStore } from './journal.store';

/**
 * «Reisetagebuch ändern»: title, subtitle, cover photo and labels in one modal (spec 1.154). Offered by the journal
 * row's ActionSheet on the list and by the journal page's ⋮ menu (1.234).
 */
export async function editJournal(
  modalController: ModalController, toastController: ToastController, store: InstanceType<typeof JournalStore>, journalKey: string,
): Promise<void> {
  const current = store.journals().find((j) => j.key === journalKey);
  if (!current) return;
  const covers = store.coverChoices(journalKey);
  const modal = await modalController.create({ component: JournalEditModal, componentProps: { journal: journalFormOf(current), covers } });
  await modal.present();
  const { data, role } = await modal.onWillDismiss<JournalFormModel>();
  if (role !== 'confirm' || !data) return;
  try {
    await store.updateJournal(journalKey, journalPatch(data, current));
  } catch (error) {
    await showJournalError(toastController, store.i18n, error);
  }
}
