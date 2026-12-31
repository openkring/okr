import type { ModalController } from '@ionic/angular';

import type { AbsenceModel } from '@okr/shared-models';

/** Opens the details of an absence and waits until they are closed. The modal is loaded on demand. */
export async function showAbsenceDetails(modalController: ModalController, absence: AbsenceModel): Promise<void> {
  const { AbsenceDetailsModal } = await import('./absence-details.modal');
  const modal = await modalController.create({ component: AbsenceDetailsModal, componentProps: { absence } });
  await modal.present();
  await modal.onDidDismiss();
}
