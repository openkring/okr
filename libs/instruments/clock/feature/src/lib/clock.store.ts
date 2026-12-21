import { DestroyRef, effect, inject } from '@angular/core';
import { AlertController } from '@ionic/angular';
import { patchState, signalStore, withHooks, withMethods, withProps, withState } from '@ngrx/signals';

import { I18nService } from '@okr/shared-i18n';
import {
  CLOCK_I18N_KEYS, CLOCK_STORAGE_KEY, ClockI18n, ClockSegment, ClockSettings, DEFAULT_CLOCK_SETTINGS, StopwatchView,
  TimerPreset, TimerState, WorldClockEntry, addRecent, addToLog, addWorldClock, cancelTimer, configureTimer, finishTimer,
  hasEnded, isRunning, lapStopwatch, moveWorldClock, pauseTimer, removeWorldClock, reorderWorldClocks, resetStopwatch,
  restoreClock, resumeTimer, serializeClock, startStopwatch, startTimer, stopStopwatch, toMeasurement,
} from '@okr/instruments-clock-util';

import { ClockSound } from './clock-sound';

function readStorage(): string | null {
  try {
    return localStorage.getItem(CLOCK_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStorage(value: string): void {
  try {
    localStorage.setItem(CLOCK_STORAGE_KEY, value);
  } catch {
    // storage blocked: the lists stay in memory for this visit
  }
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

type ClockState = ClockSettings & { now: number };

/**
 * State of the Uhr (spec 3.65): selected segment, Weltuhr list, stopwatch, Messprotokoll, timer and «Zuletzt» —
 * all on this device (local storage), nothing in Firestore. Running stopwatch and timer are stored as timestamps,
 * so they survive a reload. Root-provided, so a running timer still rings while the member is elsewhere in the
 * app. `now` ticks every second, and every frame while a stopwatch runs and the page is visible.
 */
export const ClockStore = signalStore(
  { providedIn: 'root' },
  withState<ClockState>({ ...DEFAULT_CLOCK_SETTINGS, now: Date.now() }),
  withProps(() => ({
    i18nService: inject(I18nService),
    alertController: inject(AlertController),
    sound: new ClockSound(),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(CLOCK_I18N_KEYS) as ClockI18n,
  })),
  withMethods((store) => {
    const now = () => Date.now();
    const setTimer = (timer: TimerState) => patchState(store, { timer, now: now() });
    let alertOpen = false;

    const announceEnd = async (): Promise<void> => {
      store.sound.play(store.timer().sound);
      if (alertOpen) return;
      alertOpen = true;
      const alert = await store.alertController.create({
        header: store.timer().name || store.i18n.timer_recentTitle(),
        message: store.i18n.timer_done(),
        buttons: [{ text: store.i18n.timer_ok(), role: 'confirm' }],
      });
      await alert.present();
      await alert.onDidDismiss();
      alertOpen = false;
      if (store.timer().status === 'done') setTimer(cancelTimer(store.timer()));
    };

    return {
      setSegment: (segment: ClockSegment): void => patchState(store, { segment }),
      tick: (): void => {
        patchState(store, { now: now() });
        if (hasEnded(store.timer(), store.now())) {
          setTimer(finishTimer(store.timer()));
          void announceEnd();
        }
      },

      // Weltuhr
      addWorld: (entry: WorldClockEntry): boolean => {
        const next = addWorldClock(store.world(), entry);
        patchState(store, { world: next });
        return next.some((e) => e.locationKey === entry.locationKey);
      },
      removeWorld: (key: string): void => patchState(store, { world: removeWorldClock(store.world(), key) }),
      moveWorld: (key: string, step: -1 | 1): void => patchState(store, { world: moveWorldClock(store.world(), key, step) }),
      reorderWorld: (from: number, to: number): void => patchState(store, { world: reorderWorldClocks(store.world(), from, to) }),

      // Stoppuhr
      startStopwatch: (): void => patchState(store, { stopwatch: startStopwatch(store.stopwatch(), now()), now: now() }),
      stopStopwatch: (): void => patchState(store, { stopwatch: stopStopwatch(store.stopwatch(), now()), now: now() }),
      lap: (): void => {
        patchState(store, { stopwatch: lapStopwatch(store.stopwatch(), now()) });
        void store.sound.tap();
      },
      /** Resets the stopwatch; a finished measurement goes into the Messprotokoll. Returns whether it did. */
      resetStopwatch: (): boolean => {
        const entry = toMeasurement(store.stopwatch(), newId());
        patchState(store, { stopwatch: resetStopwatch(), log: entry ? addToLog(store.log(), entry) : store.log() });
        return !!entry;
      },
      setStopwatchView: (stopwatchView: StopwatchView): void => patchState(store, { stopwatchView }),
      renameMeasurement: (id: string, name: string): void =>
        patchState(store, { log: store.log().map((e) => (e.id === id ? { ...e, name: name.trim() } : e)) }),
      deleteMeasurement: (id: string): void => patchState(store, { log: store.log().filter((e) => e.id !== id) }),

      // Timer
      configureTimer: (patch: Partial<Pick<TimerState, 'durationMs' | 'name' | 'sound'>>): void =>
        setTimer(configureTimer(store.timer(), patch)),
      startTimer: (): void => {
        store.sound.prime();
        const t = store.timer();
        if (t.durationMs <= 0) return;
        patchState(store, { recent: addRecent(store.recent(), { durationMs: t.durationMs, name: t.name, sound: t.sound }) });
        setTimer(startTimer(t, now()));
      },
      startPreset: (preset: TimerPreset): void => {
        store.sound.prime();
        const t = configureTimer(cancelTimer(store.timer()), preset);
        patchState(store, { recent: addRecent(store.recent(), preset) });
        setTimer(startTimer(t, now()));
      },
      removeRecent: (index: number): void => patchState(store, { recent: store.recent().filter((_, i) => i !== index) }),
      pauseTimer: (): void => setTimer(pauseTimer(store.timer(), now())),
      resumeTimer: (): void => setTimer(resumeTimer(store.timer(), now())),
      cancelTimer: (): void => setTimer(cancelTimer(store.timer())),
    };
  }),
  withHooks({
    onInit(store) {
      patchState(store, { ...restoreClock(readStorage()), now: Date.now() });
      effect(() => writeStorage(serializeClock({
        segment: store.segment(), world: store.world(), stopwatch: store.stopwatch(), stopwatchView: store.stopwatchView(),
        log: store.log(), timer: store.timer(), recent: store.recent(),
      })));

      // once a second for the Weltuhr and the timer's end; every frame while a stopwatch runs on a visible page
      const interval = setInterval(() => store.tick(), 1000);
      let frame = 0;
      const loop = () => {
        frame = 0;
        if (!isRunning(store.stopwatch()) || document.visibilityState !== 'visible') return;
        patchState(store, { now: Date.now() });
        frame = requestAnimationFrame(loop);
      };
      effect(() => {
        if (isRunning(store.stopwatch()) && !frame) frame = requestAnimationFrame(loop);
      });
      const onVisible = () => {
        store.tick();
        if (document.visibilityState === 'visible' && isRunning(store.stopwatch()) && !frame) frame = requestAnimationFrame(loop);
      };
      document.addEventListener('visibilitychange', onVisible);
      inject(DestroyRef).onDestroy(() => {
        clearInterval(interval);
        if (frame) cancelAnimationFrame(frame);
        document.removeEventListener('visibilitychange', onVisible);
      });
      store.tick();
    },
  }),
);
