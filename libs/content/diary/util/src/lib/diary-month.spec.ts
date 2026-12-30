import { describe, expect, it } from 'vitest';

import { diaryMonthMatches, diaryMonthNames } from './diary-date.util';

describe('diaryMonthMatches', () => {
  it('lets everything through without a month', () => {
    expect(diaryMonthMatches('20260814', 0)).toBe(true);
    expect(diaryMonthMatches('20260000', 0)).toBe(true);
  });
  it('matches days and the month aggregate, in any year', () => {
    expect(diaryMonthMatches('20260814', 8)).toBe(true);
    expect(diaryMonthMatches('19840800', 8)).toBe(true);
    expect(diaryMonthMatches('20260914', 8)).toBe(false);
  });
  it('never matches a year aggregate or a malformed date', () => {
    expect(diaryMonthMatches('20260000', 8)).toBe(false);
    expect(diaryMonthMatches('', 8)).toBe(false);
  });
});

describe('diaryMonthNames', () => {
  it('names all twelve months, January first', () => {
    const names = diaryMonthNames('de');
    expect(names).toHaveLength(12);
    expect([names[0], names[11]]).toEqual(['Januar', 'Dezember']);
  });
  it('has short names in the given language', () => expect(diaryMonthNames('en', 'short')[7]).toBe('Aug'));
});
