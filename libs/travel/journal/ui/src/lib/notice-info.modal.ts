import { Component, input } from '@angular/core';
import { IonCard, IonCardContent, IonContent } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { JournalI18n, NOTICE_PLACEHOLDERS, NoticePlaceholder } from '@okr/travel-journal-util';

/**
 * Read-only help for «Nachricht an die Gäste» (1.234): who gets the mail, what the journal adds to it, templates, banner,
 * preview, the wait between two notices and the placeholders. The `{{…}}` tokens are built here, not in the i18n text:
 * translateAll strips double braces.
 */
@Component({
  selector: 'okr-notice-info-modal',
  standalone: true,
  imports: [Header, IonContent, IonCard, IonCardContent],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    p { margin: 0 0 12px; line-height: 1.5; }
    dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
    dt { font-family: monospace; font-weight: 600; }
    dd { margin: 0; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n().notice_info_title() }" [isModal]="true" />
    <ion-content>
      <ion-card>
        <ion-card-content>
          <p>{{ i18n().notice_info_p1() }}</p>
          <p>{{ i18n().notice_info_p2() }}</p>
          <p>{{ i18n().notice_info_p3() }}</p>
          <p>{{ i18n().notice_info_p4() }}</p>
          <p>{{ i18n().notice_info_placeholders() }}</p>
          <dl>
            @for (p of placeholders; track p.name) {
              <dt>{{ p.token }}</dt>
              <dd>{{ explanation(p.name) }}</dd>
            }
          </dl>
        </ion-card-content>
      </ion-card>
    </ion-content>
  `,
})
export class NoticeInfoModal {
  public readonly i18n = input.required<JournalI18n>();

  protected readonly placeholders = NOTICE_PLACEHOLDERS.map((name) => ({ name, token: `{{${name}}}` }));

  protected explanation(name: NoticePlaceholder): string {
    const i18n = this.i18n();
    switch (name) {
      case 'firstName': return i18n.notice_ph_firstName();
      case 'lastName': return i18n.notice_ph_lastName();
      case 'date': return i18n.notice_ph_date();
      case 'location': return i18n.notice_ph_location();
    }
  }
}
