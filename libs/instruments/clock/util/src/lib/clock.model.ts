/** The four functions of the Uhr, also the `:segment` of `/clock/:segment`. */
export type ClockSegment = 'world' | 'alarm' | 'stopwatch' | 'timer';
export const CLOCK_SEGMENTS: readonly ClockSegment[] = ['world', 'alarm', 'stopwatch', 'timer'];

export function isClockSegment(value: unknown): value is ClockSegment {
  return typeof value === 'string' && (CLOCK_SEGMENTS as readonly string[]).includes(value);
}

/** A row of the Weltuhr: a location of the tenant, with its IANA zone copied at the time it was added. */
export interface WorldClockEntry {
  locationKey: string;
  name: string;
  timezone: string;
  latitude: number;
  longitude: number;
}

/** The stopwatch: time is derived from `startedAt`, never counted, so it survives a reload or the background. */
export interface StopwatchState {
  /** epoch ms of the last start, `null` while stopped */
  startedAt: number | null;
  /** ms measured before the last start */
  accumulated: number;
  /** split times (total elapsed at each «Runde»), ascending */
  splits: number[];
  /** epoch ms of the very first start of this measurement, `null` before it */
  firstStartedAt: number | null;
}

export const EMPTY_STOPWATCH: StopwatchState = { startedAt: null, accumulated: 0, splits: [], firstStartedAt: null };

export type StopwatchView = 'digital' | 'chrono';

/** One finished measurement in the Messprotokoll (private, this device only). */
export interface MeasurementEntry {
  id: string;
  /** epoch ms of the first start */
  startedAt: number;
  total: number;
  /** split times as in `StopwatchState.splits` */
  splits: number[];
  name: string;
}

export type TimerSound = 'bell' | 'beep' | 'chime';
export const TIMER_SOUNDS: readonly TimerSound[] = ['bell', 'beep', 'chime'];

export type TimerStatus = 'idle' | 'running' | 'paused' | 'done';

export interface TimerState {
  durationMs: number;
  name: string;
  sound: TimerSound;
  status: TimerStatus;
  /** epoch ms at which a running timer reaches zero */
  endsAt: number | null;
  /** ms left while paused */
  remainingMs: number;
}

export const DEFAULT_TIMER: TimerState = {
  durationMs: 5 * 60_000, name: '', sound: 'bell', status: 'idle', endsAt: null, remainingMs: 5 * 60_000,
};

/** An entry of «Zuletzt». */
export interface TimerPreset {
  durationMs: number;
  name: string;
  sound: TimerSound;
}

/**
 * A Wecker entry. `time` is the device's wall clock `HH:mm`. `days` are ISO weekdays (1 = Monday …
 * 7 = Sunday, the domain of `getWeekday` in shared-util-core); `[]` rings once. `firesAt` is the
 * epoch ms a once-alarm was armed for (0 = not armed): when it has passed, the alarm switches itself off.
 */
export interface AlarmEntry {
  id: number;
  time: string;
  label: string;
  days: number[];
  enabled: boolean;
  firesAt: number;
}

/** Everything the Uhr keeps on this device. */
export interface ClockSettings {
  segment: ClockSegment;
  world: WorldClockEntry[];
  stopwatch: StopwatchState;
  stopwatchView: StopwatchView;
  log: MeasurementEntry[];
  timer: TimerState;
  recent: TimerPreset[];
  alarms: AlarmEntry[];
}

export const DEFAULT_CLOCK_SETTINGS: ClockSettings = {
  segment: 'world',
  world: [],
  stopwatch: EMPTY_STOPWATCH,
  stopwatchView: 'digital',
  log: [],
  timer: DEFAULT_TIMER,
  recent: [],
  alarms: [],
};

export const MAX_WORLD_CLOCKS = 20;
export const MAX_LOG_ENTRIES = 100;
export const MAX_RECENT_TIMERS = 10;
export const MAX_ALARMS = 30;
export const ALARM_LABEL_LENGTH = 40;
/** ISO weekdays, Monday first. */
export const ALARM_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
