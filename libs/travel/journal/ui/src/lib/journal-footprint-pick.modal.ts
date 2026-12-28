import { Component, inject, input } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList, IonNote, ModalController } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

/** One footprint the author may choose: its key, the title and a line «14.01.2027 · Neko Harbour». */
export interface PickableFootprint { key: string; title: string; facts: string; published: boolean }

export interface JournalFootprintPickI18n { title: string; draft: string; published: string }

/**
 * «Footprint wählen»: the target of «In anderen Footprint verschieben». Each row says whether the footprint is a draft
 * or published, as the guests see the section as soon as it is in a published one. A tap dismisses with the footprint
 * key and role 'confirm'. Presentational: the page builds the list and moves the section.
 */
@Component({
  selector: 'okr-journal-footprint-pick-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonItem, IonLabel, IonNote],
  styles: [`
    .badge { font-size: 0.75rem; padding: 2px 8px; border-radius: 8px; background: var(--ion-color-light); white-space: nowrap; }
    .badge.published { background: var(--ion-color-success); color: var(--ion-color-success-contrast); }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n().title }" [isModal]="true" />
    <ion-content>
      <ion-list lines="full">
        @for (footprint of footprints(); track footprint.key) {
          <ion-item button [detail]="false" (click)="choose(footprint.key)">
            <ion-label>
              <h3>{{ footprint.title }}</h3>
              <p>{{ footprint.facts }}</p>
            </ion-label>
            <ion-note slot="end" class="badge" [class.published]="footprint.published">{{ footprint.published ? i18n().published : i18n().draft }}</ion-note>
          </ion-item>
        }
      </ion-list>
    </ion-content>
  `,
})
export class JournalFootprintPickModal {
  private readonly modalController = inject(ModalController);

  public readonly footprints = input.required<PickableFootprint[]>();
  public readonly i18n = input.required<JournalFootprintPickI18n>();

  protected choose(key: string): Promise<boolean> {
    return dismissOverlay(this.modalController, key, 'confirm');
  }
}
