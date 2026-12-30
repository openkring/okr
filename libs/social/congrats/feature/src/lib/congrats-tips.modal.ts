import { Component, inject } from '@angular/core';
import { IonContent, IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';

import { CONGRATS_I18N_KEYS } from '@okr/social-congrats-util';

/** Read-only help for authors: what makes a card a good one (spec 1.251 §9.8). */
@Component({
  selector: 'okr-congrats-tips-modal',
  standalone: true,
  imports: [Header, SvgIconPipe, IonContent, IonIcon, IonItem, IonLabel, IonList],
  template: `
    <okr-header [i18n]="{ title: i18n.tips_title() }" [isModal]="true" />
    <ion-content>
      <ion-list lines="none">
        @for (tip of tips; track $index) {
          <ion-item>
            <ion-icon slot="start" src="{{ 'gift' | svgIcon }}" />
            <ion-label class="ion-text-wrap">{{ tip() }}</ion-label>
          </ion-item>
        }
      </ion-list>
    </ion-content>
  `,
})
export class CongratsTipsModal {
  protected readonly i18n = inject(I18nService).translateAll(CONGRATS_I18N_KEYS);
  protected readonly tips = [
    this.i18n.tips_idea, this.i18n.tips_short, this.i18n.tips_name, this.i18n.tips_picture, this.i18n.tips_design, this.i18n.tips_preview,
  ];
}
