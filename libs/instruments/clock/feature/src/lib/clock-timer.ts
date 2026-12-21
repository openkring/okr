import { Component, computed, inject } from '@angular/core';
import {
  ActionSheetController, IonButton, IonInput, IonItem, IonLabel, IonList, IonListHeader, IonNote, IonPicker,
  IonPickerColumn, IonPickerColumnOption, IonProgressBar, IonSelect, IonSelectOption,
} from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import {
  TIMER_SOUNDS, TimerPreset, TimerSound, formatCountdown, joinDuration, progressLeft, remaining, splitDuration,
} from '@okr/instruments-clock-util';

import { ClockStore } from './clock.store';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const MAX_NAME = 40;

/**
 * Timer: duration from three `ion-picker` columns, a name and an end sound; while running the remaining time
 * large with a progress bar, Pause/Fortsetzen and Abbrechen. «Zuletzt» lists recent timers — a tap starts one
 * again, the ActionSheet also removes it. At zero the store plays the sound, vibrates and shows an alert.
 */
@Component({
  selector: 'okr-clock-timer',
  standalone: true,
  imports: [
    IonPicker, IonPickerColumn, IonPickerColumnOption, IonButton, IonList, IonListHeader, IonItem, IonLabel, IonNote,
    IonInput, IonSelect, IonSelectOption, IonProgressBar,
  ],
  styles: [`
    .countdown { display: block; text-align: center; font-size: clamp(3rem, 14vw, 5.5rem); font-weight: 200;
      font-variant-numeric: tabular-nums; padding: 24px 16px 8px; }
    .title { display: block; text-align: center; }
    ion-progress-bar { margin: 8px 16px 0; width: auto; }
    ion-picker { max-width: 420px; margin: 8px auto 0; }
    .unit { display: block; text-align: center; font-size: 0.8rem; }
    .units { display: grid; grid-template-columns: repeat(3, 1fr); max-width: 420px; margin: 0 auto; }
    .controls { display: flex; gap: 16px; padding: 16px; max-width: 480px; margin: 0 auto; }
    .controls ion-button { flex: 1; }
    .settings { max-width: 480px; margin: 0 auto; }
    .recent-time { font-variant-numeric: tabular-nums; }
  `],
  template: `
    @if (idle()) {
      <ion-picker>
        <ion-picker-column [value]="parts().hours" (ionChange)="setPart('hours', $event.detail.value)">
          @for (h of hours; track h) { <ion-picker-column-option [value]="h">{{ h }}</ion-picker-column-option> }
        </ion-picker-column>
        <ion-picker-column [value]="parts().minutes" (ionChange)="setPart('minutes', $event.detail.value)">
          @for (m of sixty; track m) { <ion-picker-column-option [value]="m">{{ m }}</ion-picker-column-option> }
        </ion-picker-column>
        <ion-picker-column [value]="parts().seconds" (ionChange)="setPart('seconds', $event.detail.value)">
          @for (s of sixty; track s) { <ion-picker-column-option [value]="s">{{ s }}</ion-picker-column-option> }
        </ion-picker-column>
      </ion-picker>
      <div class="units">
        <ion-note class="unit">{{ i18n.timer_hours() }}</ion-note>
        <ion-note class="unit">{{ i18n.timer_minutes() }}</ion-note>
        <ion-note class="unit">{{ i18n.timer_seconds() }}</ion-note>
      </div>
      <ion-list class="settings" lines="full">
        <ion-item>
          <ion-input [label]="i18n.timer_name()" labelPlacement="stacked" [placeholder]="i18n.timer_namePlaceholder()"
            [maxlength]="maxName" [value]="timer().name" (ionInput)="setName($event.detail.value)" />
        </ion-item>
        <ion-item>
          <ion-select [label]="i18n.timer_sound()" interface="popover" [value]="timer().sound" (ionChange)="setSound($event.detail.value)">
            @for (s of sounds; track s) { <ion-select-option [value]="s">{{ soundLabel(s) }}</ion-select-option> }
          </ion-select>
        </ion-item>
      </ion-list>
      <div class="controls">
        <ion-button color="success" [disabled]="timer().durationMs <= 0" (click)="store.startTimer()">{{ i18n.timer_start() }}</ion-button>
      </div>
    } @else {
      <span class="countdown">{{ reading() }}</span>
      @if (timer().name) { <ion-note class="title">{{ timer().name }}</ion-note> }
      <ion-progress-bar [value]="progress()" />
      <div class="controls">
        <ion-button color="medium" (click)="store.cancelTimer()">{{ i18n.timer_cancel() }}</ion-button>
        @if (timer().status === 'running') {
          <ion-button color="warning" (click)="store.pauseTimer()">{{ i18n.timer_pause() }}</ion-button>
        } @else if (timer().status === 'paused') {
          <ion-button color="success" (click)="store.resumeTimer()">{{ i18n.timer_resume() }}</ion-button>
        }
      </div>
    }
    <ion-list lines="full">
      <ion-list-header><ion-label>{{ i18n.timer_recent() }}</ion-label></ion-list-header>
      @for (preset of store.recent(); track $index) {
        <ion-item [button]="true" (click)="openActions(preset, $index)">
          <ion-label>
            <span class="recent-time">{{ format(preset.durationMs) }}</span>
            @if (preset.name) { <ion-note> · {{ preset.name }}</ion-note> }
          </ion-label>
        </ion-item>
      } @empty {
        <ion-item><ion-label color="medium">{{ i18n.timer_recentEmpty() }}</ion-label></ion-item>
      }
    </ion-list>
  `,
})
export class ClockTimer {
  protected readonly store = inject(ClockStore);
  private readonly env = inject(ENV);
  private readonly actionSheetController = inject(ActionSheetController);

  protected readonly i18n = this.store.i18n;
  protected readonly hours = range(24);
  protected readonly sixty = range(60);
  protected readonly sounds = TIMER_SOUNDS;
  protected readonly maxName = MAX_NAME;
  protected readonly format = formatCountdown;

  protected readonly timer = this.store.timer;
  protected readonly idle = computed(() => this.timer().status === 'idle');
  protected readonly parts = computed(() => splitDuration(this.timer().durationMs));
  protected readonly reading = computed(() => formatCountdown(remaining(this.timer(), this.store.now())));
  protected readonly progress = computed(() => progressLeft(this.timer(), this.store.now()));

  protected setPart(part: 'hours' | 'minutes' | 'seconds', value: unknown): void {
    const p = { ...this.parts(), [part]: Number(value) };
    this.store.configureTimer({ durationMs: joinDuration(p.hours, p.minutes, p.seconds) });
  }

  protected setName(value: string | null | undefined): void {
    this.store.configureTimer({ name: (value ?? '').slice(0, MAX_NAME) });
  }

  protected setSound(value: unknown): void {
    if ((TIMER_SOUNDS as readonly unknown[]).includes(value)) this.store.configureTimer({ sound: value as TimerSound });
  }

  protected soundLabel(sound: TimerSound): string {
    switch (sound) {
      case 'beep': return this.i18n.timer_sound_beep();
      case 'chime': return this.i18n.timer_sound_chime();
      default: return this.i18n.timer_sound_bell();
    }
  }

  protected async openActions(preset: TimerPreset, index: number): Promise<void> {
    const imgix = this.env.services.imgixBaseUrl;
    const options = createActionSheetOptions(preset.name || formatCountdown(preset.durationMs));
    options.buttons = [
      createActionSheetButton('start', this.i18n.timer_start(), imgix, 'play'),
      createActionSheetButton('delete', this.i18n.log_delete(), imgix, 'trash'),
      createActionSheetButton('cancel', this.i18n.action_cancel(), imgix, 'cancel'),
    ];
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss<{ action?: string }>();
    if (data?.action === 'start') this.store.startPreset(preset);
    else if (data?.action === 'delete') this.store.removeRecent(index);
  }
}
