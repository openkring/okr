import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonLabel, IonMenuButton, IonNote, IonPopover, IonSegment,
  IonSegmentButton, IonTitle, IonToolbar, ModalController,
} from '@ionic/angular';

import { ModelSelectService } from '@okr/shared-feature';
import { SvgIconPipe } from '@okr/shared-pipes';
import { contextMenuId } from '@okr/shared-util-core';
import { AlertService } from '@okr/shared-util-angular';
import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { TimezoneService } from '@okr/location-data-access';
import { CLOCK_SEGMENTS, ClockSegment, MAX_WORLD_CLOCKS, isClockSegment, isValidTimeZone } from '@okr/instruments-clock-util';

import { ClockAlarm } from './clock-alarm';
import { ClockStore } from './clock.store';
import { ClockStopwatch } from './clock-stopwatch';
import { ClockTimer } from './clock-timer';
import { ClockWorld } from './clock-world';
import { exportMeasurementLog } from './clock-log-export';

/** The DB context menu of the page (catalogued by the `clock` block). */
export const CLOCK_CONTEXT_MENU = 'c-clock';

/**
 * «Uhr» (spec 3.65) on `/clock/:segment`: Weltuhr, Wecker, Stoppuhr and Timer as segments under the header, the
 * selected one in the URL and remembered on this device. Actions sit in the «…» context menu (`c-clock`), the
 * Stoppuhr's view toggle left of it. The Wecker needs the native app (an alarm must ring while the app is
 * closed) and is not offered in the browser; there it rings as an OS notification (`ClockNotifications`).
 */
@Component({
  selector: 'okr-clock-page',
  standalone: true,
  imports: [
    SvgIconPipe, Menu, ClockWorld, ClockAlarm, ClockStopwatch, ClockTimer,
    IonHeader, IonToolbar, IonButtons, IonButton, IonMenuButton, IonTitle, IonIcon, IonPopover, IonContent,
    IonSegment, IonSegmentButton, IonLabel, IonNote,
  ],
  styles: [`
    ion-segment-button { min-width: auto; text-transform: none; }
    .note { display: block; padding: 24px 16px; text-align: center; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ i18n.title() }}</ion-title>
        <ion-buttons slot="end">
          @if (current() === 'stopwatch') {
            <ion-button [title]="viewToggleLabel()" (click)="toggleView()">
              <ion-icon slot="icon-only" src="{{ (store.stopwatchView() === 'digital' ? 'time' : 'list') | svgIcon }}" />
            </ion-button>
          }
          @if (menuItemsStore.canOpen(contextMenu)) {
            <ion-button id="{{ popupId }}">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true"
              [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
              <ng-template>
                <ion-content><okr-menu [menuName]="contextMenu" /></ion-content>
              </ng-template>
            </ion-popover>
          }
        </ion-buttons>
      </ion-toolbar>
      <ion-toolbar color="light">
        <ion-segment [scrollable]="true" [value]="current()" (ionChange)="onSegmentChange($event.detail.value)">
          @for (s of segments; track s) {
            <ion-segment-button [value]="s"><ion-label>{{ segmentLabel(s) }}</ion-label></ion-segment-button>
          }
        </ion-segment>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @switch (current()) {
        @case ('world') { <okr-clock-world /> }
        @case ('alarm') {
          @if (isNative) { <okr-clock-alarm /> } @else { <ion-note class="note">{{ i18n.alarm_nativeOnly() }}</ion-note> }
        }
        @case ('stopwatch') { <okr-clock-stopwatch /> }
        @case ('timer') { <okr-clock-timer /> }
      }
    </ion-content>
  `,
})
export class ClockPage {
  protected readonly store = inject(ClockStore);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly router = inject(Router);
  private readonly modalController = inject(ModalController);
  private readonly modelSelect = inject(ModelSelectService);
  private readonly timezoneService = inject(TimezoneService);
  private readonly alertService = inject(AlertService);

  /** Route `:segment`; missing or unknown → the segment last used on this device. */
  public readonly segment = input<string | undefined>(undefined);

  protected readonly i18n = this.store.i18n;
  protected readonly contextMenu = CLOCK_CONTEXT_MENU;
  protected readonly popupId = contextMenuId('c_clock');
  protected readonly isNative = Capacitor.isNativePlatform();
  /** The Wecker only in the native app (Decisions 4). */
  protected readonly segments: readonly ClockSegment[] = this.isNative ? CLOCK_SEGMENTS : CLOCK_SEGMENTS.filter((s) => s !== 'alarm');

  protected readonly current = computed<ClockSegment>(() => this.store.segment());
  protected readonly viewToggleLabel = computed(() =>
    this.store.stopwatchView() === 'digital' ? this.i18n.stopwatch_viewChrono() : this.i18n.stopwatch_viewDigital());

  constructor() {
    // the URL wins over the remembered segment; a link to the Wecker in the browser still shows its note
    effect(() => {
      const param = this.segment();
      if (isClockSegment(param)) untracked(() => this.store.setSegment(param));
    });
  }

  protected segmentLabel(segment: ClockSegment): string {
    switch (segment) {
      case 'alarm': return this.i18n.segment_alarm();
      case 'stopwatch': return this.i18n.segment_stopwatch();
      case 'timer': return this.i18n.segment_timer();
      default: return this.i18n.segment_world();
    }
  }

  protected onSegmentChange(value: unknown): void {
    if (!isClockSegment(value)) return;
    this.select(value);
  }

  private select(segment: ClockSegment): void {
    if (this.store.segment() === segment) return;
    this.store.setSegment(segment);
    void this.router.navigate(['/clock', segment], { replaceUrl: true });
  }

  protected toggleView(): void {
    this.store.setStopwatchView(this.store.stopwatchView() === 'digital' ? 'chrono' : 'digital');
  }

  /** Context-menu actions: DB `call` items whose `url` is the method name. */
  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const method = $event.detail.data;
    if (!method) return;
    switch (method) {
      case 'addWorldClock': this.select('world'); await this.addWorldClock(); break;
      case 'addAlarm':
        if (!this.isNative) { await this.alertService.showToast(this.i18n.alarm_nativeOnly()); break; }
        this.select('alarm'); await this.store.editAlarm(); break;
      case 'showMeasurementLog': this.select('stopwatch'); await this.showLog(); break;
      case 'exportMeasurementLog': await exportMeasurementLog(this.store.log(), this.i18n); break;
      default: this.alertService.error(`ClockPage.onPopoverDismiss: unknown method ${method}`);
    }
  }

  /** «Ort hinzufügen»: a location of the tenant; its zone from the location, else asked for now. */
  private async addWorldClock(): Promise<void> {
    if (this.store.world().length >= MAX_WORLD_CLOCKS) { await this.alertService.showToast(this.i18n.world_full()); return; }
    const result = await this.modelSelect.selectLocation('', true, false, false);
    if (result?.kind !== 'predefined' || !result.location.okey) return;
    const location = result.location;
    if (!location.latitude && !location.longitude && !location.timezone) {
      await this.alertService.showToast(this.i18n.world_noPosition());
      return;
    }
    let timezone = isValidTimeZone(location.timezone) ? location.timezone : undefined;
    if (!timezone) {
      try {
        timezone = await this.timezoneService.lookup(location.latitude, location.longitude);
      } catch {
        timezone = undefined;
      }
    }
    if (!isValidTimeZone(timezone)) { await this.alertService.showToast(this.i18n.world_zoneError()); return; }
    this.store.addWorld({
      locationKey: location.okey, name: location.name, timezone,
      latitude: location.latitude, longitude: location.longitude,
    });
  }

  private async showLog(): Promise<void> {
    const { ClockLogModal } = await import('./clock-log.modal');
    const modal = await this.modalController.create({ component: ClockLogModal, cssClass: 'modal-wide' });
    await modal.present();
  }
}
