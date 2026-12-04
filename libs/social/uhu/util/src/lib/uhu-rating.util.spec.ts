import { describe, expect, it } from 'vitest';
import { DateFormat, getTodayStr, subDuration } from '@okr/shared-util-core';
import { ratingMonth, selectRatingsToPublish } from './uhu-rating.util';

const today = '20261129';

describe('ratingMonth', () => {
  it('returns yyyy-mm', () => {
    expect(ratingMonth('2026-11-29 14:03')).toBe('2026-11');
    expect(ratingMonth('20261129140300')).toBe('2026-11');
  });
});

describe('selectRatingsToPublish', () => {
  it('holds a single fresh rating back', () => {
    expect(selectRatingsToPublish([{ helperKey: 'h1', queuedAt: '20261129100000' }], today)).toEqual([]);
  });
  it('publishes a rating that waited 14 days', () => {
    const old = subDuration(today, { days: 14 }, DateFormat.StoreDate);
    expect(selectRatingsToPublish([{ helperKey: 'h1', queuedAt: old + '100000' }], today)).toEqual(['h1']);
    const young = subDuration(today, { days: 13 }, DateFormat.StoreDate);
    expect(selectRatingsToPublish([{ helperKey: 'h1', queuedAt: young }], today)).toEqual([]);
  });
  it('publishes when two are queued, once per helper', () => {
    const q = [
      { helperKey: 'h1', queuedAt: '20261129100000' },
      { helperKey: 'h1', queuedAt: '20261129110000' },
      { helperKey: 'h2', queuedAt: '20261129110000' },
    ];
    expect(selectRatingsToPublish(q, today)).toEqual(['h1']);
  });
  it('accepts the clock default', () => {
    expect(selectRatingsToPublish([], getTodayStr())).toEqual([]);
  });
});

describe('selectRatingsToPublish for library entries', () => {
  const T = '20261129100000';
  it('groups by entryKey when present', () => {
    expect(selectRatingsToPublish([{ helperKey: '', entryKey: 'e1', queuedAt: T }, { helperKey: '', entryKey: 'e1', queuedAt: T }], today)).toEqual(['e1']);
  });
  it('keeps two entries apart', () => {
    expect(selectRatingsToPublish([{ helperKey: '', entryKey: 'e1', queuedAt: T }, { helperKey: '', entryKey: 'e2', queuedAt: T }], today)).toEqual([]);
  });
});
