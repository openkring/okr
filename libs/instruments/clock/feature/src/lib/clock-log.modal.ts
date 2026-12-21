import { Component, computed, inject, signal } from '@angular/core';
import { ActionSheetController, AlertController, IonContent, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { Header } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions, okrPrompt } from '@okr/shared-util-angular';
import { MeasurementEntry, formatStopwatch, lapTimes } from '@okr/instruments-clock-util';

import { ClockStore } from './clock.store';
import { formatLogDate } from './clock-log-export';

/**
 * Messprotokoll: the measurements kept by «Zurücksetzen», newest first, private to this device. A tap opens the
 * ActionSheet (Umbenennen, Runden anzeigen, Löschen); the CSV export is in the page's context menu. A list
 * manager, not an edit form — every action applies at once.
 */
@Component({
  selector: 'okr-clock-log-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonItem, IonLabel, IonNote],
  styles: [`
    .total { font-variant-numeric: tabular-nums; }
    .laps { font-variant-numeric: tabular-nums; padding-left: 32px; }
    .empty { display: block; padding: 24px 16px; text-align: center; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.log_title() }" [isModal]="true" />
    <ion-content>
      <ion-list lines="full">
        @for (row of rows(); track row.entry.id) {
          <ion-item [button]="true" (click)="openActions(row.entry)">
            <ion-label>
              <h2>{{ row.entry.name || row.date }}</h2>
              @if (row.entry.name) { <ion-note>{{ row.date }}</ion-note> }
            </ion-label>
            <span slot="end" class="total">{{ row.total }}</span>
          </ion-item>
          @if (expanded() === row.entry.id) {
            @for (lap of row.laps; track $index) {
              <ion-item lines="none" class="laps">
                <ion-label color="medium">{{ i18n.stopwatch_lap() }} {{ $index + 1 }}</ion-label>
                <span slot="end">{{ lap }}</span>
              </ion-item>
            } @empty {
              <ion-item lines="none" class="laps"><ion-label color="medium">{{ i18n.log_noLaps() }}</ion-label></ion-item>
            }
          }
        }
      </ion-list>
      @if (rows().length === 0) {
        <ion-note class="empty">{{ i18n.log_empty() }}</ion-note>
      }
    </ion-content>
  `,
})
export class ClockLogModal {
  protected readonly store = inject(ClockStore);
  private readonly env = inject(ENV);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertController = inject(AlertController);

  protected readonly i18n = this.store.i18n;
  protected readonly expanded = signal('');
  protected readonly rows = computed(() => this.store.log().map((entry) => ({
    entry,
    date: formatLogDate(entry.startedAt),
    total: formatStopwatch(entry.total),
    laps: lapTimes(entry.splits).map(formatStopwatch),
  })));

  protected async openActions(entry: MeasurementEntry): Promise<void> {
    const imgix = this.env.services.imgixBaseUrl;
    const options = createActionSheetOptions(entry.name || formatLogDate(entry.startedAt));
    options.buttons = [
      createActionSheetButton('rename', this.i18n.log_rename(), imgix, 'edit'),
      createActionSheetButton('laps', this.i18n.log_laps(), imgix, 'list'),
      createActionSheetButton('delete', this.i18n.log_delete(), imgix, 'trash'),
      createActionSheetButton('cancel', this.i18n.action_cancel(), imgix, 'cancel'),
    ];
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss<{ action?: string }>();
    switch (data?.action) {
      case 'rename': {
        const name = await okrPrompt(this.alertController, this.i18n.log_namePrompt(), this.i18n.log_namePrompt(),
          this.i18n.ok(), this.i18n.cancel(), entry.name, 'text');
        if (name !== undefined) this.store.renameMeasurement(entry.id, name.slice(0, 60));
        break;
      }
      case 'laps': this.expanded.update((id) => (id === entry.id ? '' : entry.id)); break;
      case 'delete': this.store.deleteMeasurement(entry.id); break;
    }
  }
}
