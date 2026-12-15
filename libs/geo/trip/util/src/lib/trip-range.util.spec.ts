import { describe, expect, it } from 'vitest';
import { TripModel } from '@okr/shared-models';
import { getTripRanges, hasEarlierTripMonths, mergeTrips, tripYearRange } from './trip-range.util';

const december = new Date(2026, 11, 15);
const january = new Date(2026, 0, 3);

function trip(okey: string, state = 'closed'): TripModel {
  return { okey, state } as TripModel;
}

describe('getTripRanges', () => {
  it('opens with the current and the previous month, until the end of the year', () => {
    expect(getTripRanges(2026, 0, new Date(2026, 4, 31))).toEqual([{ from: '20260401', to: '20261231' }]);
  });

  it('opens a past year with its last two months', () => {
    expect(getTripRanges(2025, 0, december)).toEqual([{ from: '20251101', to: '20251231' }]);
  });

  it('adds one range per earlier month, newest first', () => {
    expect(getTripRanges(2026, 2, december)).toEqual([
      { from: '20261101', to: '20261231' },
      { from: '20261001', to: '20261031' },
      { from: '20260901', to: '20260931' },
    ]);
  });

  it('never goes beyond January of the selected year', () => {
    const ranges = getTripRanges(2026, 12, december) ?? [];
    expect(ranges).toHaveLength(11);
    expect(ranges[ranges.length - 1].from).toBe('20260101');
    expect(getTripRanges(2026, 12, january)).toEqual([{ from: '20260101', to: '20261231' }]);
  });

  it('has no bound for all years', () => {
    expect(getTripRanges(99, 0, december)).toBeUndefined();
  });
});

describe('hasEarlierTripMonths', () => {
  it('is true until January is loaded', () => {
    expect(hasEarlierTripMonths(2026, 0, december)).toBe(true);
    expect(hasEarlierTripMonths(2026, 9, december)).toBe(true);
    expect(hasEarlierTripMonths(2026, 10, december)).toBe(false);
  });

  it('is false in January, in February and for all years', () => {
    expect(hasEarlierTripMonths(2026, 0, january)).toBe(false);
    expect(hasEarlierTripMonths(2026, 0, new Date(2026, 1, 10))).toBe(false);
    expect(hasEarlierTripMonths(99, 0, december)).toBe(false);
  });
});

describe('tripYearRange', () => {
  it('covers the whole year', () => {
    expect(tripYearRange(2026)).toEqual({ from: '20260101', to: '20261231' });
  });
});

describe('mergeTrips', () => {
  it('drops duplicates and keeps the copy of the earlier list', () => {
    const merged = mergeTrips([[trip('a', 'closed')], [trip('a', 'open'), trip('b', 'open')]]);
    expect(merged.map(t => [t.okey, t.state])).toEqual([['a', 'closed'], ['b', 'open']]);
  });

  it('returns an empty list for no lists', () => {
    expect(mergeTrips([])).toEqual([]);
  });
});
