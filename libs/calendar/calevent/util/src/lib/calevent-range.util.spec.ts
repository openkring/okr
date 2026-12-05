import { CalEventModel } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import { defaultListRange, extendRange, isDateInRange, mergeMonthSnapshots, monthQuery, monthsToLoad, overlapsRange, rangeForYearParam, rangeFromCalendarView, rangeStartingAt, savedOutsideRangeMessage } from './calevent-range.util';

const at = (s: string) => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));

describe('defaultListRange', () => {
  it('spans a week back and a month ahead', () =>
    expect(defaultListRange(at('20261205'))).toEqual({ from: '20261128', to: '20270105' }));
  it('clamps the month end', () =>
    expect(defaultListRange(at('20270131')).to).toBe('20270228'));
});

describe('extendRange', () => {
  it('adds a month later', () =>
    expect(extendRange({ from: '20261128', to: '20270105' }, 'later', 1).to).toBe('20270205'));
  it('adds a month earlier', () =>
    expect(extendRange({ from: '20261128', to: '20270105' }, 'earlier', 1).from).toBe('20261028'));
  it('trims the far end beyond 24 months', () =>
    expect(extendRange({ from: '20250101', to: '20261231' }, 'later', 6))
      .toEqual({ from: '20250701', to: '20270630' }));
  it('trims the near end when extending earlier beyond 24 months', () =>
    expect(extendRange({ from: '20250101', to: '20261231' }, 'earlier', 6))
      .toEqual({ from: '20240701', to: '20260630' }));
});

describe('rangeStartingAt', () => {
  it('covers the whole month', () =>
    expect(rangeStartingAt('202702')).toEqual({ from: '20270201', to: '20270228' }));
  it('crosses the year end', () =>
    expect(rangeStartingAt('202612')).toEqual({ from: '20261201', to: '20261231' }));
});

describe('rangeForYearParam', () => {
  const today = at('20261205');
  it('jumps to January of another year', () =>
    expect(rangeForYearParam(2027, today)).toEqual({ from: '20270101', to: '20270131' }));
  it.each([2026, 98, 99, NaN])('falls back to the default for %s', y =>
    expect(rangeForYearParam(y, today)).toEqual(defaultListRange(today)));
});

describe('monthsToLoad', () => {
  it('includes the look-back month and crosses the year', () =>
    expect(monthsToLoad({ from: '20261128', to: '20270105' })).toEqual(['202610', '202611', '202612', '202701']));
  it('looks back across January', () =>
    expect(monthsToLoad({ from: '20270131', to: '20270201' })).toEqual(['202612', '202701', '202702']));
});

describe('monthQuery', () => {
  it('bounds December by January', () =>
    expect(monthQuery('202612')).toEqual([
      { key: 'startDate', operator: '>=', value: '20261201' },
      { key: 'startDate', operator: '<', value: '20270101' }]));
  it('handles February of a leap year', () =>
    expect(monthQuery('202802')[1].value).toBe('20280301'));
});

describe('overlapsRange', () => {
  const range = { from: '20261201', to: '20261231' };
  it('keeps a multi-day event from the month before', () =>
    expect(overlapsRange({ startDate: '20261128', endDate: '20261203' }, range)).toBe(true));
  it('drops a single-day event before the range', () =>
    expect(overlapsRange({ startDate: '20261130', endDate: '' }, range)).toBe(false));
  it('keeps an event on the last day', () =>
    expect(overlapsRange({ startDate: '20261231', endDate: '' }, range)).toBe(true));
  it('drops an event after the range', () =>
    expect(overlapsRange({ startDate: '20270101', endDate: '' }, range)).toBe(false));
});

describe('isDateInRange', () => {
  const range = { from: '20261201', to: '20261231' };
  it('includes both ends', () => {
    expect(isDateInRange('20261201', range)).toBe(true);
    expect(isDateInRange('20261231', range)).toBe(true);
  });
  it('excludes a date after the end', () =>
    expect(isDateInRange('20270701', range)).toBe(false));
});

describe('rangeFromCalendarView', () => {
  it('makes the exclusive end inclusive', () =>
    expect(rangeFromCalendarView(at('20261130'), at('20270111'))).toEqual({ from: '20261130', to: '20270110' }));
});

describe('mergeMonthSnapshots', () => {
  it('shows an event moved between months once, in its newer form', () => {
    const old = { okey: 'a', startDate: '20261130', startTime: '10:00' } as CalEventModel;
    const moved = { ...old, startDate: '20261202' };
    expect(mergeMonthSnapshots([[old], [moved]])).toEqual([moved]);
  });
  it('sorts by date and time', () => {
    const late = { okey: 'b', startDate: '20261202', startTime: '18:00' } as CalEventModel;
    const early = { okey: 'c', startDate: '20261202', startTime: '08:00' } as CalEventModel;
    const before = { okey: 'd', startDate: '20261201', startTime: '' } as CalEventModel;
    expect(mergeMonthSnapshots([[late, early], [before]]).map(e => e.okey)).toEqual(['d', 'c', 'b']);
  });
});

describe('savedOutsideRangeMessage', () => {
  const template = 'Der Termin «{name}» ist am {date} gespeichert.';
  it('fills name and date', () =>
    expect(savedOutsideRangeMessage(template, 'Training', 'Do, 1. Juli 2027')).toBe('Der Termin «Training» ist am Do, 1. Juli 2027 gespeichert.'));
  it('escapes the stored name: the toast renders HTML', () =>
    expect(savedOutsideRangeMessage(template, '<img src=x onerror=alert(1)> & "Co"', '1.7.2027'))
      .toBe('Der Termin «&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Co&quot;» ist am 1.7.2027 gespeichert.'));
});
