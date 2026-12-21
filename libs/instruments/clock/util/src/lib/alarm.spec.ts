import { describe, expect, it } from 'vitest';

import {
  alarmDaysKind, alarmNotificationIds, alarmOccurrences, armAlarm, expireAlarms, newAlarmFormModel, nextAlarmFire, removeAlarm,
  saveAlarm, setAlarmEnabled, sortAlarms,
} from './alarm.util';
import { alarmValidations } from './alarm.validations';
import { AlarmEntry, MAX_ALARMS } from './clock.model';
import { restoreClock, serializeClock } from './clock-persist';

// Monday 2026-12-21 10:00 local time
const MON_10 = new Date(2026, 11, 21, 10, 0, 0, 0).getTime();
const at = (day: number, h: number, m: number) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const alarm = (over: Partial<AlarmEntry> = {}): AlarmEntry =>
  ({ id: 1, time: '07:00', label: '', days: [], enabled: true, firesAt: 0, ...over });

describe('nextAlarmFire', () => {
  it('rings a once-alarm today when its time is ahead, else tomorrow', () => {
    expect(nextAlarmFire({ time: '11:30', days: [] }, MON_10)).toBe(at(21, 11, 30));
    expect(nextAlarmFire({ time: '07:00', days: [] }, MON_10)).toBe(at(22, 7, 0));
    expect(nextAlarmFire({ time: '10:00', days: [] }, MON_10)).toBe(at(22, 10, 0));
  });
  it('picks the next ticked weekday', () => {
    expect(nextAlarmFire({ time: '07:00', days: [1] }, MON_10)).toBe(at(28, 7, 0));   // next Monday
    expect(nextAlarmFire({ time: '07:00', days: [6, 7] }, MON_10)).toBe(at(26, 7, 0)); // Saturday
    expect(nextAlarmFire({ time: '12:00', days: [1, 3] }, MON_10)).toBe(at(21, 12, 0)); // later today
  });
});

describe('alarm list', () => {
  it('adds with the next free id, switched on and armed', () => {
    const list = saveAlarm([alarm({ id: 4 })], { time: '11:30', label: ' Run ', days: [] }, MON_10);
    expect(list[1]).toEqual({ id: 5, time: '11:30', label: 'Run', days: [], enabled: true, firesAt: at(21, 11, 30) });
  });
  it('updates in place, keeps only valid weekdays, sorted, and re-arms', () => {
    const list = saveAlarm([alarm({ enabled: false })], { time: '08:00', label: 'x', days: ['5', '1', '9', '1'] }, MON_10, 1);
    expect(list).toEqual([{ id: 1, time: '08:00', label: 'x', days: [1, 5], enabled: true, firesAt: 0 }]);
  });
  it('refuses a new alarm when full', () => {
    const full = Array.from({ length: MAX_ALARMS }, (_, i) => alarm({ id: i + 1 }));
    expect(saveAlarm(full, newAlarmFormModel(), MON_10)).toBe(full);
  });
  it('toggles, removes and sorts', () => {
    const list = [alarm({ id: 1, time: '09:00' }), alarm({ id: 2, time: '06:15', days: [1] })];
    expect(setAlarmEnabled(list, 1, false, MON_10)[0]).toMatchObject({ enabled: false, firesAt: 0 });
    expect(armAlarm(list[0], true, MON_10).firesAt).toBe(at(22, 9, 0));
    expect(removeAlarm(list, 1).map((a) => a.id)).toEqual([2]);
    expect(sortAlarms(list).map((a) => a.id)).toEqual([2, 1]);
  });
  it('switches a once-alarm off after it rang, leaves repeating ones', () => {
    const list = [alarm({ id: 1, firesAt: MON_10 - 1 }), alarm({ id: 2, days: [1], firesAt: 0 }), alarm({ id: 3, firesAt: MON_10 + 1 })];
    const out = expireAlarms(list, MON_10);
    expect(out.map((a) => a.enabled)).toEqual([false, true, true]);
    expect(expireAlarms(out, MON_10)).toBe(out);
  });
  it('names notification ids per weekday', () => {
    expect(alarmNotificationIds({ id: 3, days: [] })).toEqual([300]);
    expect(alarmNotificationIds({ id: 3, days: [1, 7] })).toEqual([301, 307]);
  });
  it('lists the next exact rings', () => {
    expect(alarmOccurrences({ time: '07:00', days: [] }, MON_10)).toEqual([at(22, 7, 0)]);
    expect(alarmOccurrences({ time: '07:00', days: [1] }, MON_10)).toEqual([at(28, 7, 0), new Date(2027, 0, 4, 7, 0).getTime(),
      new Date(2027, 0, 11, 7, 0).getTime(), new Date(2027, 0, 18, 7, 0).getTime()]);
    expect(alarmOccurrences({ time: '07:00', days: [1, 2, 3, 4, 5, 6, 7] }, MON_10)).toHaveLength(14);
  });
  it('describes the days', () => {
    expect(alarmDaysKind([])).toBe('once');
    expect(alarmDaysKind([7, 6])).toBe('weekend');
    expect(alarmDaysKind([1, 2, 3, 4, 5])).toBe('weekdays');
    expect(alarmDaysKind([1, 2, 3, 4, 5, 6, 7])).toBe('daily');
    expect(alarmDaysKind([2])).toBe('custom');
  });
});

describe('alarmValidations', () => {
  it('accepts a valid form and rejects a bad time or day', () => {
    expect(alarmValidations({ time: '06:30', label: '', days: ['1'] }).isValid()).toBe(true);
    expect(alarmValidations({ time: '24:00', label: '', days: [] }).hasErrors('time')).toBe(true);
    expect(alarmValidations({ time: '06:30', label: '', days: ['8'] }).hasErrors('days')).toBe(true);
    expect(alarmValidations({ time: '06:30', label: 'x'.repeat(41), days: [] }).hasErrors('label')).toBe(true);
  });
});

describe('alarm persistence', () => {
  it('round-trips and drops broken entries', () => {
    const s = restoreClock(null);
    s.alarms = [alarm({ id: 2, days: [1, 5] })];
    expect(restoreClock(serializeClock(s)).alarms).toEqual(s.alarms);
    const raw = JSON.stringify({ alarms: [{ id: 1, time: '7:00' }, { id: 0, time: '07:00' }, { id: 3, time: '07:00', days: [9, 2] }] });
    expect(restoreClock(raw).alarms).toEqual([{ id: 3, time: '07:00', label: '', days: [2], enabled: false, firesAt: 0 }]);
  });
});
