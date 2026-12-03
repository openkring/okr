import { Component, computed, input } from '@angular/core';
import { IonBadge, IonContent, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { SESSION_STATUS_ORDER, SessionStatus, getSessionStatusColor } from '@okr/session-util';
import { AocI18n } from '@okr/aoc-util';
import { Header } from '@okr/shared-ui';

interface StatusInfo { status: SessionStatus; color: string; label: string; description: string; }

/** Read-only explanation of the four session states shown in the AOC session list. */
@Component({
  selector: 'okr-session-status-info-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonItem, IonLabel, IonBadge, IonNote],
  styles: [`
    ion-badge { min-width: 5.5rem; margin-right: 12px; }
    ion-label p { white-space: normal; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n().session_info_title() }" [isModal]="true" />
    <ion-content class="ion-padding">
      <ion-note>{{ i18n().session_info_intro() }}</ion-note>
      <ion-list lines="full">
        @for (info of infos(); track info.status) {
          <ion-item>
            <ion-badge slot="start" [color]="info.color">{{ info.label }}</ion-badge>
            <ion-label class="ion-text-wrap"><p>{{ info.description }}</p></ion-label>
          </ion-item>
        }
      </ion-list>
    </ion-content>
  `,
})
export class SessionStatusInfoModal {
  public i18n = input.required<AocI18n>();

  protected infos = computed<StatusInfo[]>(() => {
    const i = this.i18n();
    const text: Record<SessionStatus, [string, string]> = {
      active: [i.session_status_active(), i.session_info_active()],
      stale: [i.session_status_stale(), i.session_info_stale()],
      orphaned: [i.session_status_orphaned(), i.session_info_orphaned()],
      ended: [i.session_status_ended(), i.session_info_ended()],
    };
    return SESSION_STATUS_ORDER.map(status => ({
      status,
      color: getSessionStatusColor(status),
      label: text[status][0],
      description: text[status][1],
    }));
  });
}
