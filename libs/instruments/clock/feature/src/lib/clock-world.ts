import { Component, computed, inject } from '@angular/core';
import {
  ActionSheetController, IonButton, IonIcon, IonItem, IonLabel, IonList, IonNote, IonReorder, IonReorderGroup,
  ItemReorderEventDetail, ModalController,
} from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import {
  WorldClockEntry, deviceTimeZone, formatOffset, formatZoneTime, relativeDay, relativeOffsetMinutes,
} from '@okr/instruments-clock-util';

import { ClockStore } from './clock.store';

interface WorldRow {
  entry: WorldClockEntry;
  time: string;
  note: string;
}

/**
 * Weltuhr: this device's zone first, then the chosen locations with local time, relative day and offset.
 * A tap on a row opens the time-zone map, the «…» of a row its ActionSheet; rows can be dragged into order.
 * «Ort hinzufügen» lives in the page's context menu.
 */
@Component({
  selector: 'okr-clock-world',
  standalone: true,
  imports: [SvgIconPipe, IonList, IonItem, IonLabel, IonNote, IonButton, IonIcon, IonReorderGroup, IonReorder],
  styles: [`
    .time { font-size: 1.8rem; font-variant-numeric: tabular-nums; font-weight: 300; margin: 0 4px 0 12px; }
    .empty { display: block; padding: 24px 16px; text-align: center; }
  `],
  template: `
    <ion-list lines="full">
      <ion-item>
        <ion-icon slot="start" src="{{ 'location' | svgIcon }}" />
        <ion-label>
          <h2>{{ i18n.world_here() }}</h2>
          <ion-note>{{ hereZone }}</ion-note>
        </ion-label>
        <span slot="end" class="time">{{ hereTime() }}</span>
      </ion-item>
      <ion-reorder-group [disabled]="rows().length < 2" (ionItemReorder)="onReorder($event)">
        @for (row of rows(); track row.entry.locationKey) {
          <ion-item>
            <ion-label (click)="showMap(row.entry)">
              <h2>{{ row.entry.name }}</h2>
              <ion-note>{{ row.note }}</ion-note>
            </ion-label>
            <span slot="end" class="time" (click)="showMap(row.entry)">{{ row.time }}</span>
            <ion-button slot="end" fill="clear" color="medium" [attr.aria-label]="i18n.action_title()" (click)="openActions(row.entry)">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-reorder slot="end" />
          </ion-item>
        }
      </ion-reorder-group>
    </ion-list>
    @if (rows().length === 0) {
      <ion-note class="empty">{{ i18n.world_empty() }}</ion-note>
    }
  `,
})
export class ClockWorld {
  protected readonly store = inject(ClockStore);
  private readonly env = inject(ENV);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly modalController = inject(ModalController);

  protected readonly i18n = this.store.i18n;
  protected readonly hereZone = deviceTimeZone();
  // `now` ticks every second; the minute only changes the text once a minute
  protected readonly hereTime = computed(() => formatZoneTime(this.hereZone, new Date(this.store.now())));

  protected readonly rows = computed<WorldRow[]>(() => {
    const date = new Date(this.store.now());
    // the labels are read here so a language switch re-renders the notes
    const days = { [-1]: this.i18n.world_yesterday(), 0: this.i18n.world_today(), 1: this.i18n.world_tomorrow() };
    return this.store.world().map((entry) => ({
      entry,
      time: formatZoneTime(entry.timezone, date),
      note: `${days[relativeDay(entry.timezone, this.hereZone, date)]}, ${formatOffset(relativeOffsetMinutes(entry.timezone, this.hereZone, date))}`,
    }));
  });

  protected onReorder(event: CustomEvent<ItemReorderEventDetail>): void {
    this.store.reorderWorld(event.detail.from, event.detail.to);
    event.detail.complete();
  }

  protected async openActions(entry: WorldClockEntry): Promise<void> {
    const imgix = this.env.services.imgixBaseUrl;
    const index = this.store.world().findIndex((e) => e.locationKey === entry.locationKey);
    const options = createActionSheetOptions(entry.name);
    options.buttons = [createActionSheetButton('map', this.i18n.action_showMap(), imgix, 'map')];
    if (index > 0) options.buttons.push(createActionSheetButton('up', this.i18n.action_up(), imgix, 'arrow-up'));
    if (index < this.store.world().length - 1) options.buttons.push(createActionSheetButton('down', this.i18n.action_down(), imgix, 'arrow-down'));
    options.buttons.push(createActionSheetButton('remove', this.i18n.action_remove(), imgix, 'trash'));
    options.buttons.push(createActionSheetButton('cancel', this.i18n.action_cancel(), imgix, 'cancel'));
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss<{ action?: string }>();
    switch (data?.action) {
      case 'map': await this.showMap(entry); break;
      case 'up': this.store.moveWorld(entry.locationKey, -1); break;
      case 'down': this.store.moveWorld(entry.locationKey, 1); break;
      case 'remove': this.store.removeWorld(entry.locationKey); break;
    }
  }

  protected async showMap(entry?: WorldClockEntry): Promise<void> {
    const { ClockMapModal } = await import('./clock-map.modal');
    const modal = await this.modalController.create({
      component: ClockMapModal,
      componentProps: { selectedKey: entry?.locationKey ?? '' },
      cssClass: 'modal-fullscreen',
    });
    await modal.present();
  }
}
