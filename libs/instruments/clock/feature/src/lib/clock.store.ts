import { DestroyRef, effect, inject } from '@angular/core';
import { AlertController, ModalController } from '@ionic/angular';
import { patchState, signalStore, withHooks, withMethods, withProps, withState } from '@ngrx/signals';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import {
  AlarmEntry, AlarmFormModel, CLOCK_I18N_KEYS, MAX_ALARMS, expireAlarms, removeAlarm, saveAlarm, setAlarmEnabled, CLOCK_STORAGE_KEY, ClockI18n, ClockSegment, ClockSettings, DEFAULT_CLOCK_SETTINGS, StopwatchView,
  TimerPreset, TimerState, WorldClockEntry, addRecent, addToLog, addWorldClock, cancelTimer, configureTimer, finishTimer,
  hasEnded, isRunning, lapStopwatch, moveWorldClock, pauseTimer, removeWorldClock, reorderWorldClocks, resetStopwatch,
  restoreClock, resumeTimer, serializeClock, startStopwatch, startTimer, stopStopwatch, toMeasurement,
} from '@okr/instruments-clock-util';

import { ClockNotifications, NotifyPermission, NotifyText } from './clock-notify';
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

type ClockState = ClockSettings & {
  now: number;
  /** may the app show notifications — without it the Wecker cannot ring */
  notifyPermission: NotifyPermission;
  /** Android 12+: «Wecker und Erinnerungen» granted, so alarms ring on the minute */
  exactAllowed: boolean;
};

/**
 * State of the Uhr (spec 3.65): selected segment, Weltuhr list, stopwatch, Messprotokoll, timer and «Zuletzt» —
 * all on this device (local storage), nothing in Firestore. Running stopwatch and timer are stored as timestamps,
 * so they survive a reload. Root-provided, so a running timer still rings while the member is elsewhere in the
 * app. `now` ticks every second, and every frame while a stopwatch runs and the page is visible.
 */
export const ClockStore = signalStore(
  { providedIn: 'root' },
  withState<ClockState>({ ...DEFAULT_CLOCK_SETTINGS, now: Date.now(), notifyPermission: 'unavailable', exactAllowed: true }),
  withProps(() => ({
    i18nService: inject(I18nService),
    alertController: inject(AlertController),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    appStore: inject(AppStore),
    sound: new ClockSound(),
    notify: new ClockNotifications(),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(CLOCK_I18N_KEYS) as ClockI18n,
  })),
  withMethods((store) => {
    const now = () => Date.now();
    const setTimer = (timer: TimerState) => patchState(store, { timer, now: now() });
    let alertOpen = false;

    const alarmText = (alarm: AlarmEntry): NotifyText => ({
      title: alarm.label || store.i18n.alarm_defaultTitle(),
      body: `${alarm.time} · ${store.i18n.alarm_ringing()}`,
    });
    const timerText = (): NotifyText => ({
      title: store.timer().name || store.i18n.timer_notifyTitle(),
      body: store.i18n.timer_done(),
    });
    const syncAlarms = (): void => {
      store.notify.channelName = store.i18n.alarm_channel();
      void store.notify.syncAlarms(store.alarms(), alarmText, now());
    };
    const setAlarms = (alarms: AlarmEntry[]): void => {
      patchState(store, { alarms });
      syncAlarms();
    };
    /** the timer runs: let the OS ring its end in case the app is in the background by then */
    const scheduleTimerEnd = (): void => {
      const endsAt = store.timer().endsAt;
      store.notify.channelName = store.i18n.alarm_channel();
      if (endsAt) void store.notify.scheduleTimer(endsAt, timerText());
    };
    const refreshNotify = async (request: boolean): Promise<NotifyPermission> => {
      const notifyPermission = await store.notify.permission(request);
      const exactAllowed = await store.notify.exactAllowed();
      patchState(store, { notifyPermission, exactAllowed });
      return notifyPermission;
    };

    const announce = async (header: string, message: string): Promise<void> => {
      alertOpen = true;
      const alert = await store.alertController.create({
        header, message, buttons: [{ text: store.i18n.timer_ok(), role: 'confirm' }],
      });
      await alert.present();
      await alert.onDidDismiss();
      alertOpen = false;
    };

    const toast = (message: string): Promise<void> => store.alertService.showToast(message);

    const announceAlarm = async (alarmId: number): Promise<void> => {
      const alarm = store.alarms().find((a) => a.id === alarmId);
      if (!alarm) return;
      store.sound.play('bell');
      if (!alertOpen) await announce(alarm.label || store.i18n.alarm_defaultTitle(), `${alarm.time} · ${store.i18n.alarm_ringing()}`);
      patchState(store, { alarms: expireAlarms(store.alarms(), now()) });
    };

    const announceEnd = async (): Promise<void> => {
      void store.notify.cancelTimer();   // rung here: no OS banner on top
      store.sound.play(store.timer().sound);
      if (alertOpen) return;
      await announce(store.timer().name || store.i18n.timer_recentTitle(), store.i18n.timer_done());
      if (store.timer().status === 'done') setTimer(cancelTimer(store.timer()));
    };

    return {
      setSegment: (segment: ClockSegment): void => patchState(store, { segment }),
      tick: (): void => {
        patchState(store, { now: now(), alarms: expireAlarms(store.alarms(), now()) });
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

      // Wecker
      refreshNotify: (request = false): Promise<NotifyPermission> => refreshNotify(request),
      openExactSettings: async (): Promise<void> => {
        await store.notify.openExactSettings();
        await refreshNotify(false);
        syncAlarms();
      },
      setAlarmEnabled: async (id: number, enabled: boolean): Promise<void> => {
        if (enabled) await refreshNotify(true);
        setAlarms(setAlarmEnabled(store.alarms(), id, enabled, now()));
      },
      /** Opens the Wecker editor: new (`alarm` undefined) or an existing one, and saves what it returns. */
      editAlarm: async (alarm?: AlarmEntry): Promise<void> => {
        if (!alarm && store.alarms().length >= MAX_ALARMS) { await toast(store.i18n.alarm_full()); return; }
        // dynamic: the modal lib is only loaded when the Wecker is edited
        const { AlarmEditModal } = await import('@okr/instruments-clock-ui');
        const modal = await store.modalController.create({
          component: AlarmEditModal,
          componentProps: { alarm, locale: store.appStore.appConfig().locale },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<AlarmFormModel>();
        if (role !== 'confirm' || !data) return;
        await refreshNotify(true);
        const next = saveAlarm(store.alarms(), data, now(), alarm?.id);
        if (next === store.alarms()) { await toast(store.i18n.alarm_full()); return; }
        setAlarms(next);
      },
      deleteAlarm: (id: number): void => setAlarms(removeAlarm(store.alarms(), id)),
      announceAlarm: (alarmId: number): Promise<void> => announceAlarm(alarmId),
      syncAlarms: (): void => syncAlarms(),

      // Timer
      configureTimer: (patch: Partial<Pick<TimerState, 'durationMs' | 'name' | 'sound'>>): void =>
        setTimer(configureTimer(store.timer(), patch)),
      startTimer: (): void => {
        store.sound.prime();
        const t = store.timer();
        if (t.durationMs <= 0) return;
        patchState(store, { recent: addRecent(store.recent(), { durationMs: t.durationMs, name: t.name, sound: t.sound }) });
        setTimer(startTimer(t, now()));
        void refreshNotify(true).then(() => scheduleTimerEnd());
      },
      startPreset: (preset: TimerPreset): void => {
        store.sound.prime();
        const t = configureTimer(cancelTimer(store.timer()), preset);
        patchState(store, { recent: addRecent(store.recent(), preset) });
        setTimer(startTimer(t, now()));
        void refreshNotify(true).then(() => scheduleTimerEnd());
      },
      removeRecent: (index: number): void => patchState(store, { recent: store.recent().filter((_, i) => i !== index) }),
      pauseTimer: (): void => {
        setTimer(pauseTimer(store.timer(), now()));
        void store.notify.cancelTimer();
      },
      resumeTimer: (): void => {
        setTimer(resumeTimer(store.timer(), now()));
        scheduleTimerEnd();
      },
      cancelTimer: (): void => {
        setTimer(cancelTimer(store.timer()));
        void store.notify.cancelTimer();
      },
    };
  }),
  withHooks({
    onInit(store) {
      patchState(store, { ...restoreClock(readStorage()), now: Date.now() });
      effect(() => writeStorage(serializeClock({
        segment: store.segment(), world: store.world(), stopwatch: store.stopwatch(), stopwatchView: store.stopwatchView(),
        log: store.log(), timer: store.timer(), recent: store.recent(), alarms: store.alarms(),
      })));

      // Wecker: expire once-alarms that rang while the app was closed, re-plan the rest (Android plans
      // single rings a few weeks ahead), and ring in the app when a Wecker fires while it is open
      patchState(store, { alarms: expireAlarms(store.alarms(), Date.now()) });
      void store.refreshNotify(false).then(() => store.syncAlarms());
      let stopListening: () => void = () => undefined;
      void store.notify.onAlarmInForeground((id) => void store.announceAlarm(id)).then((stop) => (stopListening = stop));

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
        stopListening();
      });
      store.tick();
    },
  }),
);
