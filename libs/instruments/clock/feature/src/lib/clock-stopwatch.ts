import { Component, computed, inject } from '@angular/core';
import { IonButton, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { AlertService } from '@okr/shared-util-angular';
import {
  elapsed, formatStopwatch, hasMeasurement, isRunning, lapExtremes, lapTimes, minuteSubdialAngle, secondHandAngle,
} from '@okr/instruments-clock-util';

import { ClockStore } from './clock.store';

interface LapRow { no: number; time: string; mark: 'fastest' | 'slowest' | '' }

/** The 60 ticks of the dial, every fifth long. */
const TICKS = Array.from({ length: 60 }, (_, i) => ({ angle: i * 6, long: i % 5 === 0 }));
const NUMBERS = Array.from({ length: 12 }, (_, i) => {
  const value = (i + 1) * 5;
  const rad = ((value * 6 - 90) * Math.PI) / 180;
  return { value, x: 100 + Math.cos(rad) * 70, y: 100 + Math.sin(rad) * 70 + 4 };
});

/**
 * Stoppuhr: digital (`mm:ss.hh`) or chronometer dial (60-second scale, 30-minute sub-dial), chosen with the
 * header's view toggle. Start/Stopp and Runde/Zurücksetzen; resetting a measurement keeps it in the
 * Messprotokoll. Colours come from the Ionic palette, so light and dark mode follow the tenant.
 */
@Component({
  selector: 'okr-clock-stopwatch',
  standalone: true,
  imports: [IonButton, IonList, IonItem, IonLabel, IonNote],
  styles: [`
    .display { display: flex; justify-content: center; padding: 24px 16px 8px; }
    .digital { font-size: clamp(3rem, 14vw, 5.5rem); font-weight: 200; font-variant-numeric: tabular-nums; }
    svg { width: min(80vw, 340px); height: auto; }
    .face { fill: var(--ion-color-light); stroke: var(--ion-color-medium); stroke-width: 1; }
    .tick { stroke: var(--ion-color-medium); stroke-width: 1; }
    .tick.long { stroke: var(--ion-text-color, #000); stroke-width: 2; }
    .num { fill: var(--ion-text-color, #000); font-size: 11px; text-anchor: middle; }
    .sub { fill: none; stroke: var(--ion-color-medium); stroke-width: 1; }
    .hand { stroke: var(--ion-color-danger); stroke-width: 2; stroke-linecap: round; }
    .subhand { stroke: var(--ion-color-primary); stroke-width: 2; stroke-linecap: round; }
    .hub { fill: var(--ion-color-danger); }
    .readout { fill: var(--ion-text-color, #000); font-size: 13px; text-anchor: middle; font-variant-numeric: tabular-nums; }
    .controls { display: flex; justify-content: space-between; gap: 16px; padding: 8px 16px 16px; max-width: 480px; margin: 0 auto; }
    .controls ion-button { flex: 1; }
    .lap-time { font-variant-numeric: tabular-nums; }
  `],
  template: `
    <div class="display">
      @if (store.stopwatchView() === 'digital') {
        <span class="digital">{{ reading() }}</span>
      } @else {
        <svg viewBox="0 0 200 200" role="img" [attr.aria-label]="reading()">
          <circle class="face" cx="100" cy="100" r="96" />
          @for (tick of ticks; track tick.angle) {
            <line class="tick" [class.long]="tick.long" x1="100" [attr.y1]="tick.long ? 8 : 10" x2="100" y2="16"
              [attr.transform]="'rotate(' + tick.angle + ' 100 100)'" />
          }
          @for (n of numbers; track n.value) {
            <text class="num" [attr.x]="n.x" [attr.y]="n.y">{{ n.value }}</text>
          }
          <circle class="sub" cx="100" cy="62" r="18" />
          <line class="subhand" x1="100" y1="62" x2="100" y2="48" [attr.transform]="'rotate(' + subAngle() + ' 100 62)'" />
          <text class="readout" x="100" y="146">{{ reading() }}</text>
          <line class="hand" x1="100" y1="116" x2="100" y2="12" [attr.transform]="'rotate(' + secondAngle() + ' 100 100)'" />
          <circle class="hub" cx="100" cy="100" r="4" />
        </svg>
      }
    </div>
    <div class="controls">
      @if (running()) {
        <ion-button color="medium" (click)="store.lap()">{{ i18n.stopwatch_lap() }}</ion-button>
        <ion-button color="danger" (click)="store.stopStopwatch()">{{ i18n.stopwatch_stop() }}</ion-button>
      } @else {
        <ion-button color="medium" [disabled]="!canReset()" (click)="reset()">{{ i18n.stopwatch_reset() }}</ion-button>
        <ion-button color="success" (click)="store.startStopwatch()">{{ i18n.stopwatch_start() }}</ion-button>
      }
    </div>
    @if (laps().length) {
      <ion-list lines="full">
        @for (lap of laps(); track lap.no) {
          <ion-item>
            <ion-label [color]="lap.mark === 'fastest' ? 'success' : lap.mark === 'slowest' ? 'danger' : undefined">
              {{ i18n.stopwatch_lap() }} {{ lap.no }}
              @if (lap.mark) { <ion-note> · {{ lap.mark === 'fastest' ? i18n.stopwatch_fastest() : i18n.stopwatch_slowest() }}</ion-note> }
            </ion-label>
            <span slot="end" class="lap-time">{{ lap.time }}</span>
          </ion-item>
        }
      </ion-list>
    }
  `,
})
export class ClockStopwatch {
  protected readonly store = inject(ClockStore);
  private readonly alertService = inject(AlertService);
  protected readonly i18n = this.store.i18n;
  protected readonly ticks = TICKS;
  protected readonly numbers = NUMBERS;

  private readonly ms = computed(() => elapsed(this.store.stopwatch(), this.store.now()));
  protected readonly running = computed(() => isRunning(this.store.stopwatch()));
  protected readonly canReset = computed(() => hasMeasurement(this.store.stopwatch()));
  protected readonly reading = computed(() => formatStopwatch(this.ms()));
  protected readonly secondAngle = computed(() => secondHandAngle(this.ms()));
  protected readonly subAngle = computed(() => minuteSubdialAngle(this.ms()));

  /** Newest lap first, the running lap included while the stopwatch runs. */
  protected readonly laps = computed<LapRow[]>(() => {
    const splits = this.store.stopwatch().splits;
    if (!splits.length) return [];
    const done = lapTimes(splits);
    const extremes = lapExtremes(done);
    const rows: LapRow[] = done.map((t, i) => ({
      no: i + 1, time: formatStopwatch(t),
      mark: extremes?.fastest === i ? 'fastest' : extremes?.slowest === i ? 'slowest' : '',
    }));
    const current = this.ms() - splits[splits.length - 1];
    if (current > 0) rows.push({ no: rows.length + 1, time: formatStopwatch(current), mark: '' });
    return rows.reverse();
  });

  protected async reset(): Promise<void> {
    if (this.store.resetStopwatch()) await this.alertService.showToast(this.i18n.stopwatch_saved());
  }
}
