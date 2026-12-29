import { Injector } from '@angular/core';
import { ModalController } from '@ionic/angular';

import { CongratsService } from '@okr/social-congrats-data-access';
import type { ShowCongrats } from '@okr/social-congrats-data-access';

import { CongratsViewModal } from './congrats-view.modal';

const POLL_MS = 1500;

/** Greets with one card (spec 1.251 §5): waits until no other dialog is open and the app is in front. */
export const showCongrats: ShowCongrats = async (injector, card) => {
  const modalController = injector.get(ModalController);
  // first the file: without it the card would be shown, and used up, incomplete
  const file = await injector.get(CongratsService).readFile(card);
  while (document.visibilityState !== 'visible' || await modalController.getTop()) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
  const modal = await modalController.create({
    component: CongratsViewModal,
    componentProps: { card, file, isGreeting: true },
    cssClass: 'modal-fullscreen',
  });
  await modal.present();
  return true;
};
