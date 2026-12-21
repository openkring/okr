import {
  AlarmEntry, ClockSettings, DEFAULT_CLOCK_SETTINGS, MAX_ALARMS, DEFAULT_TIMER, EMPTY_STOPWATCH, MAX_LOG_ENTRIES, MAX_RECENT_TIMERS,
  MAX_WORLD_CLOCKS, MeasurementEntry, StopwatchState, TIMER_SOUNDS, TimerPreset, TimerSound, TimerState,
  WorldClockEntry, isClockSegment,
} from './clock.model';
import { isValidTimeZone } from './timezone.util';
import { isAlarmTime } from './alarm.util';

export const CLOCK_STORAGE_KEY = 'okr.clock.v1';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const nonNeg = (v: unknown, fallback: number): number => Math.max(0, num(v, fallback));
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const nullableNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const numList = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0) : [];
const sound = (v: unknown): TimerSound => ((TIMER_SOUNDS as readonly unknown[]).includes(v) ? (v as TimerSound) : 'bell');

function restoreWorld(v: unknown): WorldClockEntry[] {
  if (!Array.isArray(v)) return [];
  const out: WorldClockEntry[] = [];
  for (const e of v) {
    if (!isObj(e) || typeof e['locationKey'] !== 'string' || !e['locationKey'] || !isValidTimeZone(e['timezone'])) continue;
    if (out.some((o) => o.locationKey === e['locationKey'])) continue;
    out.push({
      locationKey: e['locationKey'], name: str(e['name']), timezone: e['timezone'] as string,
      latitude: num(e['latitude'], 0), longitude: num(e['longitude'], 0),
    });
  }
  return out.slice(0, MAX_WORLD_CLOCKS);
}

function restoreStopwatch(v: unknown): StopwatchState {
  if (!isObj(v)) return { ...EMPTY_STOPWATCH };
  return {
    startedAt: nullableNum(v['startedAt']),
    accumulated: nonNeg(v['accumulated'], 0),
    splits: numList(v['splits']),
    firstStartedAt: nullableNum(v['firstStartedAt']),
  };
}

function restoreLog(v: unknown): MeasurementEntry[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((e): e is Obj => isObj(e) && typeof e['id'] === 'string' && typeof e['total'] === 'number')
    .map((e) => ({
      id: e['id'] as string, startedAt: num(e['startedAt'], 0), total: nonNeg(e['total'], 0),
      splits: numList(e['splits']), name: str(e['name']),
    }))
    .slice(0, MAX_LOG_ENTRIES);
}

function restoreTimer(v: unknown): TimerState {
  if (!isObj(v)) return { ...DEFAULT_TIMER };
  const durationMs = nonNeg(v['durationMs'], DEFAULT_TIMER.durationMs);
  const status = v['status'];
  const base = { durationMs, name: str(v['name']), sound: sound(v['sound']) };
  if (status === 'running' && nullableNum(v['endsAt']) !== null) {
    return { ...base, status: 'running', endsAt: v['endsAt'] as number, remainingMs: nonNeg(v['remainingMs'], durationMs) };
  }
  if (status === 'paused') return { ...base, status: 'paused', endsAt: null, remainingMs: nonNeg(v['remainingMs'], durationMs) };
  if (status === 'done') return { ...base, status: 'done', endsAt: null, remainingMs: 0 };
  return { ...base, status: 'idle', endsAt: null, remainingMs: durationMs };
}

function restoreRecent(v: unknown): TimerPreset[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((p): p is Obj => isObj(p) && typeof p['durationMs'] === 'number' && p['durationMs'] > 0)
    .map((p) => ({ durationMs: p['durationMs'] as number, name: str(p['name']), sound: sound(p['sound']) }))
    .slice(0, MAX_RECENT_TIMERS);
}

function restoreAlarms(v: unknown): AlarmEntry[] {
  if (!Array.isArray(v)) return [];
  const out: AlarmEntry[] = [];
  for (const a of v) {
    if (!isObj(a) || typeof a['id'] !== 'number' || a['id'] < 1 || !isAlarmTime(a['time'])) continue;
    if (out.some((o) => o.id === a['id'])) continue;
    const days = Array.isArray(a['days'])
      ? [...new Set(a['days'].filter((d): d is number => Number.isInteger(d) && d >= 1 && d <= 7))].sort()
      : [];
    out.push({
      id: a['id'] as number, time: a['time'] as string, label: str(a['label']), days,
      enabled: a['enabled'] === true, firesAt: nonNeg(a['firesAt'], 0),
    });
  }
  return out.slice(0, MAX_ALARMS);
}

export function serializeClock(settings: ClockSettings): string {
  return JSON.stringify(settings);
}

/** Restores the stored state; anything missing or invalid falls back to its default, part by part. */
export function restoreClock(json: string | null): ClockSettings {
  if (!json) return structuredCloneDefaults();
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return structuredCloneDefaults();
  }
  if (!isObj(raw)) return structuredCloneDefaults();
  return {
    segment: isClockSegment(raw['segment']) ? raw['segment'] : DEFAULT_CLOCK_SETTINGS.segment,
    world: restoreWorld(raw['world']),
    stopwatch: restoreStopwatch(raw['stopwatch']),
    stopwatchView: raw['stopwatchView'] === 'chrono' ? 'chrono' : 'digital',
    log: restoreLog(raw['log']),
    timer: restoreTimer(raw['timer']),
    recent: restoreRecent(raw['recent']),
    alarms: restoreAlarms(raw['alarms']),
  };
}

function structuredCloneDefaults(): ClockSettings {
  return {
    ...DEFAULT_CLOCK_SETTINGS,
    world: [], log: [], recent: [], alarms: [],
    stopwatch: { ...EMPTY_STOPWATCH, splits: [] },
    timer: { ...DEFAULT_TIMER },
  };
}
