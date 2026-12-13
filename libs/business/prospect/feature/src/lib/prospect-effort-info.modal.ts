import { Component, input } from '@angular/core';
import { IonCard, IonCardContent, IonContent } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { ProspectI18n } from '@okr/business-prospect-util';

/**
 * Read-only explanation of the effort chart: what it shows, where the numbers come from (Claude Code
 * session logs, collected monthly by `scripts/effort-collect.mjs`), how hours and cost are counted,
 * how sessions are assigned to a prospect, and what «estimated» means for the months before the logs.
 */
@Component({
  selector: 'okr-prospect-effort-info-modal',
  standalone: true,
  imports: [Header, IonContent, IonCard, IonCardContent],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    p { margin: 0 0 12px; line-height: 1.5; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n().effort_info_title() }" [isModal]="true" />
    <ion-content>
      <ion-card>
        <ion-card-content>
          <p>{{ i18n().effort_info_p1() }}</p>
          <p>{{ i18n().effort_info_p2() }}</p>
          <p>{{ i18n().effort_info_p3() }}</p>
          <p>{{ i18n().effort_info_p4() }}</p>
          <p>{{ i18n().effort_info_p5() }}</p>
          <p>{{ i18n().effort_info_p6() }}</p>
        </ion-card-content>
      </ion-card>
    </ion-content>
  `,
})
export class ProspectEffortInfoModal {
  public readonly i18n = input.required<ProspectI18n>();
}
