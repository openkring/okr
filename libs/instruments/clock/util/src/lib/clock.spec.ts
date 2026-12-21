import { describe, expect, it } from 'vitest';

import { DEFAULT_TIMER, EMPTY_STOPWATCH, MeasurementEntry, TimerState, WorldClockEntry } from './clock.model';
import { formatCountdown, formatOffset, formatStopwatch, formatUtcOffset, joinDuration, splitDuration } from './clock-format';
import { restoreClock, serializeClock } from './clock-persist';
import {
  addToLog, elapsed, hasMeasurement, lapExtremes, lapStopwatch, lapTimes, minuteSubdialAngle, resetStopwatch,
  secondHandAngle, startStopwatch, stopStopwatch, toMeasurement,
} from './stopwatch.util';
import {
  addRecent, cancelTimer, configureTimer, hasEnded, pauseTimer, progressLeft, remaining, resumeTimer, startTimer,
} from './timer.util';
import {
  bandOfLongitude, bandOfOffset, formatZoneTime, isDayBand, isValidTimeZone, relativeDay, relativeOffsetMinutes,
  subsolarLongitude, utcBands, zoneOffsetMinutes,
} from './timezone.util';
import { addWorldClock, measurementRows, moveWorldClock, removeWorldClock, reorderWorldClocks } from './world-clock.util';

describe('formatting', () => {
  it('formats the stopwatch', () => {
    expect(formatStopwatch(0)).toBe('00:00.00');
    expect(formatStopwatch(61_234)).toBe('01:01.23');
    expect(formatStopwatch(3_600_000 + 5_670)).toBe('1:00:05.67');
    expect(formatStopwatch(-5)).toBe('00:00.00');
  });
  it('formats the countdown, rounding up', () => {
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(1)).toBe('00:01');
    expect(formatCountdown(59_001)).toBe('01:00');
    expect(formatCountdown(3_600_000)).toBe('1:00:00');
  });
  it('formats offsets', () => {
    expect(formatOffset(0)).toBe('±0 h');
    expect(formatOffset(300)).toBe('+5 h');
    expect(formatOffset(-180)).toBe('−3 h');
    expect(formatOffset(270)).toBe('+4:30 h');
    expect(formatOffset(-570)).toBe('−9:30 h');
    expect(formatUtcOffset(0)).toBe('UTC');
    expect(formatUtcOffset(330)).toBe('UTC+5:30');
    expect(formatUtcOffset(-300)).toBe('UTC−5');
  });
  it('splits and joins durations', () => {
    expect(splitDuration(3_725_000)).toEqual({ hours: 1, minutes: 2, seconds: 5 });
    expect(joinDuration(1, 2, 5)).toBe(3_725_000);
    expect(joinDuration(-1, Number.NaN, 3)).toBe(3_000);
  });
});

describe('time zones', () => {
  const winter = new Date('2026-01-15T12:00:00Z');
  const summer = new Date('2026-07-15T12:00:00Z');
  it('validates zones', () => {
    expect(isValidTimeZone('Europe/Zurich')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });
  it('knows offsets incl. DST and half hours', () => {
    expect(zoneOffsetMinutes('Europe/Zurich', winter)).toBe(60);
    expect(zoneOffsetMinutes('Europe/Zurich', summer)).toBe(120);
    expect(zoneOffsetMinutes('Asia/Kolkata', winter)).toBe(330);
    expect(zoneOffsetMinutes('America/New_York', winter)).toBe(-300);
    expect(relativeOffsetMinutes('Asia/Bangkok', 'Europe/Zurich', winter)).toBe(360);
    expect(relativeOffsetMinutes('Asia/Bangkok', 'Europe/Zurich', summer)).toBe(300);
  });
  it('tells the relative day', () => {
    const lateZurich = new Date('2026-01-15T22:30:00Z'); // 23:30 in Zurich
    expect(relativeDay('Asia/Tokyo', 'Europe/Zurich', lateZurich)).toBe(1);
    expect(relativeDay('America/Los_Angeles', 'Europe/Zurich', new Date('2026-01-15T05:00:00Z'))).toBe(-1);
    expect(relativeDay('Europe/London', 'Europe/Zurich', lateZurich)).toBe(0);
  });
  it('formats the local time', () => {
    expect(formatZoneTime('Europe/Zurich', winter)).toBe('13:00');
  });
  it('builds 25 bands covering the globe', () => {
    const bands = utcBands();
    expect(bands).toHaveLength(25);
    expect(bands[0]).toEqual({ hours: -12, west: -180, east: -172.5 });
    expect(bands[12]).toEqual({ hours: 0, west: -7.5, east: 7.5 });
    expect(bands[24]).toEqual({ hours: 12, west: 172.5, east: 180 });
  });
  it('maps longitudes and offsets to bands', () => {
    expect(bandOfLongitude(8.5)).toBe(1);
    expect(bandOfLongitude(-74)).toBe(-5);
    expect(bandOfLongitude(190)).toBe(-11);
    expect(bandOfOffset(330)).toBe(6);
    expect(bandOfOffset(-210)).toBe(-3);
    expect(bandOfOffset(840)).toBe(12);
  });
  it('places the sun and the day bands', () => {
    expect(subsolarLongitude(new Date('2026-01-15T12:00:00Z'))).toBe(0);
    expect(subsolarLongitude(new Date('2026-01-15T00:00:00Z'))).toBe(-180);
    const noon = new Date('2026-01-15T12:00:00Z');
    const bands = utcBands();
    expect(isDayBand(bands[12], noon)).toBe(true);
    expect(isDayBand(bands[0], noon)).toBe(false);
  });
});

describe('stopwatch', () => {
  it('measures from timestamps across stop and start', () => {
    let s = startStopwatch(EMPTY_STOPWATCH, 1000);
    expect(elapsed(s, 3500)).toBe(2500);
    s = lapStopwatch(s, 2000);
    s = stopStopwatch(s, 4000);
    expect(elapsed(s, 99_999)).toBe(3000);
    s = startStopwatch(s, 10_000);
    expect(elapsed(s, 10_500)).toBe(3500);
    expect(s.firstStartedAt).toBe(1000);
    expect(s.splits).toEqual([1000]);
  });
  it('ignores a lap while stopped and a double start', () => {
    const s = startStopwatch(EMPTY_STOPWATCH, 0);
    expect(startStopwatch(s, 50)).toBe(s);
    const stopped = stopStopwatch(s, 100);
    expect(lapStopwatch(stopped, 200)).toBe(stopped);
  });
  it('turns a stopped measurement into a log entry with a final lap', () => {
    let s = startStopwatch(EMPTY_STOPWATCH, 0);
    s = lapStopwatch(s, 1000);
    s = stopStopwatch(s, 2500);
    expect(hasMeasurement(s)).toBe(true);
    expect(toMeasurement(s, 'a')).toEqual({ id: 'a', startedAt: 0, total: 2500, splits: [1000, 2500], name: '' });
    expect(toMeasurement(resetStopwatch(), 'b')).toBeUndefined();
  });
  it('computes laps and marks fastest/slowest from three on', () => {
    expect(lapTimes([1000, 2500, 3000])).toEqual([1000, 1500, 500]);
    expect(lapExtremes([1000, 1500])).toBeUndefined();
    expect(lapExtremes([1000, 1500, 500])).toEqual({ fastest: 2, slowest: 1 });
    expect(lapExtremes([5, 5, 5])).toBeUndefined();
  });
  it('keeps the log newest first and capped', () => {
    const e = (id: string): MeasurementEntry => ({ id, startedAt: 0, total: 1, splits: [], name: '' });
    expect(addToLog([e('a'), e('b')], e('c'), 2).map((x) => x.id)).toEqual(['c', 'a']);
  });
  it('turns the hands', () => {
    expect(secondHandAngle(15_000)).toBe(90);
    expect(secondHandAngle(75_000)).toBe(90);
    expect(minuteSubdialAngle(15 * 60_000)).toBe(180);
  });
});

describe('timer', () => {
  const base: TimerState = { ...DEFAULT_TIMER, durationMs: 60_000, remainingMs: 60_000 };
  it('runs, pauses and resumes', () => {
    let t = startTimer(base, 0);
    expect(remaining(t, 20_000)).toBe(40_000);
    expect(progressLeft(t, 30_000)).toBe(0.5);
    t = pauseTimer(t, 20_000);
    expect(remaining(t, 99_999)).toBe(40_000);
    t = resumeTimer(t, 100_000);
    expect(t.endsAt).toBe(140_000);
    expect(hasEnded(t, 139_999)).toBe(false);
    expect(hasEnded(t, 140_000)).toBe(true);
    expect(cancelTimer(t)).toMatchObject({ status: 'idle', remainingMs: 60_000, endsAt: null });
  });
  it('does not start a zero timer and configures only while idle', () => {
    const zero = { ...base, durationMs: 0 };
    expect(startTimer(zero, 0)).toBe(zero);
    const running = startTimer(base, 0);
    expect(configureTimer(running, { durationMs: 5 })).toBe(running);
    expect(configureTimer(base, { durationMs: 5000 })).toMatchObject({ durationMs: 5000, remainingMs: 5000 });
  });
  it('keeps recent timers unique and capped', () => {
    const r = addRecent([{ durationMs: 1, name: 'Eier', sound: 'bell' }, { durationMs: 2, name: '', sound: 'bell' }],
      { durationMs: 1, name: ' Eier ', sound: 'chime' }, 2);
    expect(r).toEqual([{ durationMs: 1, name: 'Eier', sound: 'chime' }, { durationMs: 2, name: '', sound: 'bell' }]);
  });
});

describe('world clock list', () => {
  const e = (k: string): WorldClockEntry => ({ locationKey: k, name: k, timezone: 'UTC', latitude: 0, longitude: 0 });
  it('adds, removes, moves and reorders', () => {
    let list = addWorldClock([], e('a'));
    list = addWorldClock(list, e('b'));
    expect(addWorldClock(list, e('a'))).toBe(list);
    expect(addWorldClock(list, e('c'), 2)).toBe(list);
    expect(moveWorldClock(list, 'b', -1).map((x) => x.locationKey)).toEqual(['b', 'a']);
    expect(moveWorldClock(list, 'a', -1)).toBe(list);
    expect(reorderWorldClocks([e('a'), e('b'), e('c')], 0, 2).map((x) => x.locationKey)).toEqual(['b', 'c', 'a']);
    expect(removeWorldClock(list, 'a').map((x) => x.locationKey)).toEqual(['b']);
  });
  it('exports the log as rows', () => {
    const rows = measurementRows(
      [{ id: '1', startedAt: 0, total: 3000, splits: [1000, 3000], name: 'Lauf' }, { id: '2', startedAt: 0, total: 500, splits: [], name: '' }],
      { date: 'Datum', name: 'Name', total: 'Gesamt', lap: 'Runde' }, () => 'D');
    expect(rows).toEqual([
      ['Datum', 'Name', 'Gesamt', 'Runde 1', 'Runde 2'],
      ['D', 'Lauf', '00:03.00', '00:01.00', '00:02.00'],
      ['D', '', '00:00.50'],
    ]);
  });
});

describe('persistence', () => {
  it('round-trips and falls back field by field', () => {
    expect(restoreClock(null).segment).toBe('world');
    expect(restoreClock('{broken').world).toEqual([]);
    const restored = restoreClock(JSON.stringify({
      segment: 'timer',
      world: [
        { locationKey: 'a', name: 'A', timezone: 'Asia/Tokyo', latitude: 1, longitude: 2 },
        { locationKey: 'a', name: 'dup', timezone: 'Asia/Tokyo' },
        { locationKey: 'b', timezone: 'Nowhere/Land' },
      ],
      stopwatch: { startedAt: 5, accumulated: -3, splits: [1, 'x', 2] },
      stopwatchView: 'chrono',
      timer: { durationMs: 1000, status: 'running', endsAt: 2000, sound: 'siren' },
      recent: [{ durationMs: 0 }, { durationMs: 5, name: 'x' }],
    }));
    expect(restored.segment).toBe('timer');
    expect(restored.world.map((w) => w.locationKey)).toEqual(['a']);
    expect(restored.stopwatch).toEqual({ startedAt: 5, accumulated: 0, splits: [1, 2], firstStartedAt: null });
    expect(restored.stopwatchView).toBe('chrono');
    expect(restored.timer).toMatchObject({ status: 'running', endsAt: 2000, sound: 'bell' });
    expect(restored.recent).toEqual([{ durationMs: 5, name: 'x', sound: 'bell' }]);
    expect(restoreClock(serializeClock(restored))).toEqual(restored);
  });
});
