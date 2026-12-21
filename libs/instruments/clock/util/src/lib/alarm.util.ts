import { ALARM_WEEKDAYS, AlarmEntry, MAX_ALARMS } from './clock.model';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The notification id of the running timer; alarm notifications are `alarm.id * 100 + n` (≥ 100). */
export const TIMER_NOTIFICATION_ID = 1;

/** The values the Wecker edit form works on; `days` as strings for `okr-checkbox-group`. */
export interface AlarmFormModel {
  time: string;
  label: string;
  days: string[];
}

export function isAlarmTime(v: unknown): v is string {
  return typeof v === 'string' && TIME_RE.test(v);
}

function hourMinute(time: string): [number, number] {
  const [h, m] = time.split(':').map(Number);
  return [h, m];
}

/** ISO weekday (1 = Monday … 7 = Sunday) of a local date. */
function isoDay(d: Date): number {
  return d.getDay() === 0 ? 7 : d.getDay();
}

/**
 * The next time the alarm rings after `now`, in the device's local time (epoch ms). A once-alarm
 * rings today if its time is still ahead, else tomorrow.
 */
export function nextAlarmFire(alarm: Pick<AlarmEntry, 'time' | 'days'>, now: number): number {
  const [h, m] = hourMinute(alarm.time);
  for (let offset = 0; offset <= 7; offset++) {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= now) continue;
    if (alarm.days.length === 0 || alarm.days.includes(isoDay(d))) return d.getTime();
  }
  return now;   // unreachable for a valid alarm
}

export const FIRST_ALARM_NOTIFICATION_ID = 100;

/** Weekly repeating notifications (iOS): one per weekday, or one for a once-alarm. */
export function alarmNotificationIds(alarm: Pick<AlarmEntry, 'id' | 'days'>): number[] {
  return alarm.days.length ? alarm.days.map((d) => alarm.id * 100 + d) : [alarm.id * 100];
}

/**
 * The next rings of an alarm as single exact times (Android, where repeating notifications drift in
 * Doze): at most `max` within `horizonDays`, the app re-plans them each time it starts.
 */
export function alarmOccurrences(alarm: Pick<AlarmEntry, 'time' | 'days'>, now: number, max = 14, horizonDays = 28): number[] {
  const limit = now + horizonDays * 86_400_000;
  const out: number[] = [];
  let t = now;
  while (out.length < (alarm.days.length ? max : 1)) {
    t = nextAlarmFire(alarm, t);
    if (t > limit) break;
    out.push(t);
  }
  return out;
}

export function sortAlarms(alarms: AlarmEntry[]): AlarmEntry[] {
  return [...alarms].sort((a, b) => a.time.localeCompare(b.time) || a.id - b.id);
}

export function newAlarmFormModel(alarm?: AlarmEntry): AlarmFormModel {
  return alarm
    ? { time: alarm.time, label: alarm.label, days: alarm.days.map(String) }
    : { time: '07:00', label: '', days: [] };
}

function formDays(form: AlarmFormModel): number[] {
  return [...new Set(form.days.map(Number))].filter((d) => (ALARM_WEEKDAYS as readonly number[]).includes(d)).sort();
}

/** Arms (or disarms) an alarm: a once-alarm remembers when it rings. */
export function armAlarm(alarm: AlarmEntry, enabled: boolean, now: number): AlarmEntry {
  const firesAt = enabled && alarm.days.length === 0 ? nextAlarmFire(alarm, now) : 0;
  return { ...alarm, enabled, firesAt };
}

/**
 * Saves the form as a new alarm (`id` undefined) or over an existing one. A saved alarm is always
 * switched on — that is what setting a Wecker means. Returns the list unchanged when it is full.
 */
export function saveAlarm(alarms: AlarmEntry[], form: AlarmFormModel, now: number, id?: number): AlarmEntry[] {
  const fields = { time: form.time, label: form.label.trim(), days: formDays(form) };
  if (id !== undefined && alarms.some((a) => a.id === id)) {
    return alarms.map((a) => (a.id === id ? armAlarm({ ...a, ...fields }, true, now) : a));
  }
  if (alarms.length >= MAX_ALARMS) return alarms;
  const nextId = alarms.reduce((max, a) => Math.max(max, a.id), 0) + 1;
  return [...alarms, armAlarm({ id: nextId, ...fields, enabled: true, firesAt: 0 }, true, now)];
}

export function setAlarmEnabled(alarms: AlarmEntry[], id: number, enabled: boolean, now: number): AlarmEntry[] {
  return alarms.map((a) => (a.id === id ? armAlarm(a, enabled, now) : a));
}

export function removeAlarm(alarms: AlarmEntry[], id: number): AlarmEntry[] {
  return alarms.filter((a) => a.id !== id);
}

/** Once-alarms that have rung switch themselves off, like on a phone. Same list when nothing changed. */
export function expireAlarms(alarms: AlarmEntry[], now: number): AlarmEntry[] {
  if (!alarms.some((a) => a.enabled && a.days.length === 0 && a.firesAt > 0 && a.firesAt <= now)) return alarms;
  return alarms.map((a) =>
    a.enabled && a.days.length === 0 && a.firesAt > 0 && a.firesAt <= now ? { ...a, enabled: false, firesAt: 0 } : a);
}

export type AlarmDaysKind = 'once' | 'daily' | 'weekdays' | 'weekend' | 'custom';

export function alarmDaysKind(days: number[]): AlarmDaysKind {
  const key = [...days].sort().join(',');
  if (key === '') return 'once';
  if (key === '1,2,3,4,5,6,7') return 'daily';
  if (key === '1,2,3,4,5') return 'weekdays';
  if (key === '6,7') return 'weekend';
  return 'custom';
}
