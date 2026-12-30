import { ModalController } from '@ionic/angular';

import { DateAnalysisRow } from '@okr/shared-util-core';

/** One date the «Datumsanalyse» can look at, e.g. the date of birth. */
export interface DateAnalysisKind {
  key: string;
  /** resolved label, also the header of the date column */
  label: string;
  /** resolved text that says who is listed */
  hint: string;
  /** everybody who belongs to this selection, with or without a complete date */
  candidates: DateAnalysisRow[];
}

/**
 * Opens the «Datumsanalyse»: the entries whose chosen date lies between two dates. The caller reads the data and
 * checks the role. The modal loads on demand; do not export it from the barrel.
 */
export async function openDateAnalysis(modalController: ModalController, modelType: 'person' | 'org', kinds: DateAnalysisKind[]): Promise<void> {
  const { DateAnalysisModal } = await import('./date-analysis.modal');
  const modal = await modalController.create({
    component: DateAnalysisModal,
    cssClass: 'modal-fixed-height',
    componentProps: { modelType, kinds },
  });
  await modal.present();
}
