import { ModalController } from '@ionic/angular';

import { JournalFlyover } from '@okr/travel-journal-ui';
import { BaseLayerOption, flyoverLayers, FlyTimeline, JournalI18n } from '@okr/travel-journal-util';

import { routeBaseLayers } from './journal-base-layers';

/**
 * Opens the flyover full screen over the current page; it closes itself at the end (flyover design 2026-10-24).
 * `options` are the base layers offered along the route; the flight starts on `selectedId` when it can draw it.
 */
export async function openJournalFlyover(
  modalController: ModalController, timeline: FlyTimeline, options: BaseLayerOption[], selectedId: string | undefined, i18n: JournalI18n,
): Promise<void> {
  const layers = routeBaseLayers(flyoverLayers(options, selectedId), i18n);
  const modal = await modalController.create({ component: JournalFlyover, componentProps: { timeline, layers, i18n }, cssClass: 'modal-fullscreen' });
  await modal.present();
}
