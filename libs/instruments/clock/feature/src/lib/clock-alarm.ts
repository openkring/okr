import { Component, computed, inject } from '@angular/core';
import {
  ActionSheetController, IonButton, IonItem, IonLabel, IonList, IonNote, IonToggle,
} from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { AlarmEntry, alarmDaysKind, sortAlarms } from '@okr/instruments-clock-util';

import { ClockStore } from './clock.store';

interface AlarmRow {
  alarm: AlarmEntry;
  note: string;
}

/**
 * «Wecker» (spec 3.65, native app only): the alarms of this device, earliest first, each with a switch. A tap
 * on a row opens its ActionSheet (edit, delete). «Wecker stellen» lives in the page's context menu. The alarms
 * ring as OS notifications, so they also ring with the app closed; without the notification permission a note
 * says so.
 */
@Component({
  selector: 'okr-clock-alarm',
  standalone: true,
  imports: [IonList, IonItem, IonLabel, IonNote, IonToggle, IonButton],
  styles: [`
    .time { font-size: 2rem; font-variant-numeric: tabular-nums; font-weight: 300; }
    .off .time, .off ion-note { opacity: 0.5; }
    .note { display: block; padding: 16px; text-align: center; }
  `],
  template: `
    @if (store.notifyPermission() === 'denied') {
      <ion-note class="note" color="danger">{{ i18n.alarm_noPermission() }}</ion-note>
    } @else if (!store.exactAllowed() && rows().length > 0) {
      <ion-note class="note">{{ i18n.alarm_exactHint() }}</ion-note>
      <ion-button expand="block" fill="outline" (click)="store.openExactSettings()">{{ i18n.alarm_openSettings() }}</ion-button>
    }
    <ion-list lines="full">
      @for (row of rows(); track row.alarm.id) {
        <ion-item [class.off]="!row.alarm.enabled">
          <ion-label (click)="openActions(row.alarm)">
            <div class="time">{{ row.alarm.time }}</div>
            <ion-note>{{ row.note }}</ion-note>
          </ion-label>
          <ion-toggle slot="end" [checked]="row.alarm.enabled" [attr.aria-label]="row.alarm.time"
            (ionChange)="store.setAlarmEnabled(row.alarm.id, $event.detail.checked)" />
        </ion-item>
      }
    </ion-list>
    @if (rows().length === 0) {
      <ion-note class="note">{{ i18n.alarm_empty() }}</ion-note>
    }
  `,
})
export class ClockAlarm {
  protected readonly store = inject(ClockStore);
  private readonly env = inject(ENV);
  private readonly actionSheetController = inject(ActionSheetController);

  protected readonly i18n = this.store.i18n;

  protected readonly rows = computed<AlarmRow[]>(() => {
    const i = this.i18n;
    // the labels are read here so a language switch re-renders the notes
    const dayNames = [i.alarm_day_1(), i.alarm_day_2(), i.alarm_day_3(), i.alarm_day_4(), i.alarm_day_5(), i.alarm_day_6(), i.alarm_day_7()];
    const kinds = { once: i.alarm_once(), daily: i.alarm_daily(), weekdays: i.alarm_weekdays(), weekend: i.alarm_weekend() };
    return sortAlarms(this.store.alarms()).map((alarm) => {
      const kind = alarmDaysKind(alarm.days);
      const days = kind === 'custom' ? alarm.days.map((d) => dayNames[d - 1]).join(', ') : kinds[kind];
      return { alarm, note: alarm.label ? `${alarm.label} · ${days}` : days };
    });
  });

  protected async openActions(alarm: AlarmEntry): Promise<void> {
    const imgix = this.env.services.imgixBaseUrl;
    const options = createActionSheetOptions(alarm.label || alarm.time);
    options.buttons = [
      createActionSheetButton('edit', this.i18n.alarm_actionEdit(), imgix, 'edit'),
      createActionSheetButton('delete', this.i18n.alarm_actionDelete(), imgix, 'trash'),
      createActionSheetButton('cancel', this.i18n.action_cancel(), imgix, 'cancel'),
    ];
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss<{ action?: string }>();
    switch (data?.action) {
      case 'edit': await this.store.editAlarm(alarm); break;
      case 'delete': this.store.deleteAlarm(alarm.id); break;
    }
  }
}
