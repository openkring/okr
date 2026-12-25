import { describe, expect, it } from 'vitest';
import { addUsage, hasUsage, jsonBytes, parseUsage, pruneUsage, usageDay, usageDays, usageTotal } from './journal-usage.util';

describe('journal-usage.util', () => {
  it('addUsage creates a day and adds to it', () => {
    let log = addUsage({}, '20261225', { upRecords: 100, upPhotos: 2000, onlineMs: 60_000 });
    log = addUsage(log, '20261225', { downRecords: 50, downPhotos: 3000, upPhotos: 1000 });
    expect(log['20261225']).toEqual({ day: '20261225', up: { records: 100, photos: 3000 }, down: { records: 50, photos: 3000 }, onlineMs: 60_000 });
  });

  it('addUsage ignores negative, non-finite parts and a bad day', () => {
    const log = addUsage({}, '20261225', { upRecords: -5, upPhotos: NaN, downPhotos: Infinity, onlineMs: 1000 });
    expect(log['20261225'].up).toEqual({ records: 0, photos: 0 });
    expect(log['20261225'].down.photos).toBe(0);
    expect(log['20261225'].onlineMs).toBe(1000);
    expect(addUsage(log, '2026-12-25', { upRecords: 1 })).toBe(log);
  });

  it('parseUsage round-trips and drops malformed entries', () => {
    const log = addUsage({}, '20261224', { upPhotos: 10, onlineMs: 5 });
    expect(parseUsage(JSON.stringify(log))).toEqual(log);
    expect(parseUsage(undefined)).toEqual({});
    expect(parseUsage('not json')).toEqual({});
    expect(parseUsage('[1]')).toEqual({});
    expect(parseUsage(JSON.stringify({ bad: {}, '20261224': { up: { records: 'x' }, onlineMs: -1 } }))).toEqual({
      '20261224': { day: '20261224', up: { records: 0, photos: 0 }, down: { records: 0, photos: 0 }, onlineMs: 0 },
    });
  });

  it('pruneUsage keeps the last keepDays days before today', () => {
    let log = addUsage({}, '20261225', { onlineMs: 1 });
    log = addUsage(log, '20261215', { onlineMs: 1 });
    log = addUsage(log, '20261214', { onlineMs: 1 });
    expect(Object.keys(pruneUsage(log, '20261225', 10)).sort()).toEqual(['20261215', '20261225']);
    expect(Object.keys(pruneUsage(log, '20270101', 17)).sort()).toEqual(['20261215', '20261225']);
  });

  it('usageDays lists earlier days with use, newest first, at most count', () => {
    let log = addUsage({}, '20261225', { onlineMs: 1 });
    log = addUsage(log, '20261223', { upPhotos: 1 });
    log = addUsage(log, '20261224', { downRecords: 1 });
    log = addUsage(log, '20261222', {});
    expect(usageDays(log, '20261225').map((d) => d.day)).toEqual(['20261224', '20261223']);
    expect(usageDays(log, '20261225', 1).map((d) => d.day)).toEqual(['20261224']);
  });

  it('usageTotal sums the days and names the first day with use', () => {
    let log = addUsage({}, '20261225', { upRecords: 1, upPhotos: 2, downRecords: 3, downPhotos: 4, onlineMs: 5 });
    log = addUsage(log, '20261220', { upRecords: 10, onlineMs: 50 });
    log = addUsage(log, '20261210', {});
    expect(usageTotal(log)).toEqual({ day: '20261220', up: { records: 11, photos: 2 }, down: { records: 3, photos: 4 }, onlineMs: 55 });
    expect(usageTotal({}).day).toBe('');
  });

  it('hasUsage is false for an empty or missing day', () => {
    expect(hasUsage(undefined)).toBe(false);
    expect(hasUsage(addUsage({}, '20261225', {})['20261225'])).toBe(false);
  });

  it('usageDay is the device-local yyyyMMdd', () => {
    expect(usageDay(new Date(2026, 0, 5, 23, 59).getTime())).toBe('20260105');
  });

  it('jsonBytes counts UTF-8 bytes', () => {
    expect(jsonBytes({ a: 'ü' })).toBe(10);
    expect(jsonBytes(undefined)).toBe(0);
  });
});
