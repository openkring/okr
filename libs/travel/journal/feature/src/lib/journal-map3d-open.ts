import { ModalController } from '@ionic/angular';

import type { TerrainElevationService } from '@okr/mobility-tracker-data-access';
import { JournalMap3d } from '@okr/travel-journal-ui';
import { groundHeights, JournalI18n, Map3dPoint, Map3dStop } from '@okr/travel-journal-util';

/** Opens the journal in Google's 3D map, full screen over the current page (spec 1.126 §7.4). */
export async function openJournalMap3d(modalController: ModalController, terrain: Pick<TerrainElevationService, 'heights'>, view: {
  stops: Map3dStop[]; path: Map3dPoint[]; apiKey: string; language: string; i18n: JournalI18n;
}): Promise<void> {
  const modal = await modalController.create({
    component: JournalMap3d, cssClass: 'modal-fullscreen',
    componentProps: { ...view, heights: () => groundHeights((points) => terrain.heights(points), view.stops) },
  });
  await modal.present();
}
