import { describe, expect, it } from 'vitest';

import { GeminiCounters, GeminiUsageDoc } from '@okr/shared-models';

import {
  formatChf, geminiControlErrorReason, geminiLoadState, geminiSettleLoad, geminiHasMonth, geminiDayLabel, geminiRateText, geminiFeatureRows, geminiMonthLabel, geminiPreviousMonths, geminiProgress,
  geminiProjectionChf, geminiRaisedLimit, geminiRefusedDays, geminiTenantRows, geminiUtcMonth, parseChfAmount,
} from './aoc-gemini.util';

const counters = (over: Partial<GeminiCounters> = {}): GeminiCounters => ({
  calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, withoutAi: 0, ...over,
});

describe('parseChfAmount', () => {
  it.each([
    ['25', 25],
    ['25,5', 25.5],
    ['25.50', 25.5],
    ['  25.50  ', 25.5],
    ['CHF 25', 25],
    ['chf25,50', 25.5],
    ['25 CHF', 25],
    [' CHF  25.5 ', 25.5],
    ["1'000", 1000],
    ['1’000', 1000],
    ["1'000.50", 1000.5],
    ["10'000", 10000],
    ['10000', 10000],
    ['0.01', 0.01],
    ['0,5', 0.5],
  ])('accepts %s', (text, expected) => {
    expect(parseChfAmount(text)).toBe(expected);
  });

  it.each([
    [''], ['   '], ['abc'], ['0'], ['0.00'], ['-5'], ['+5'], ['25.555'], ['25,555'], ['1.000'], ['1,000'],
    ['10000.01'], ['10001'], ["1'00"], ["'1000"], ["1'0000"], ['2 5'], ['25.'], ['.5'], ['25,'], ['1e3'], ['CHF'],
    ['25 CHF CHF'], ['25,5,5'], ['25.5.5'], ['NaN'], ['Infinity'],
  ])('refuses %j', (text) => {
    expect(parseChfAmount(text)).toBeUndefined();
  });

  it('refuses a value that is not text', () => {
    expect(parseChfAmount(undefined as unknown as string)).toBeUndefined();
    expect(parseChfAmount(null as unknown as string)).toBeUndefined();
  });
});

describe('formatChf', () => {
  it('shows two decimals', () => {
    expect(formatChf(12.4)).toBe('CHF 12.40');
    expect(formatChf(0)).toBe('CHF 0.00');
    expect(formatChf(20)).toBe('CHF 20.00');
  });

  it('rounds to the cent', () => {
    expect(formatChf(1.005 + 0.0001)).toBe('CHF 1.01');
    expect(formatChf(0.014)).toBe('CHF 0.01');
  });

  it('shows a cost that rounds to nothing as less than one cent', () => {
    expect(formatChf(0.004)).toBe('< CHF 0.01');
    expect(formatChf(1e-9)).toBe('< CHF 0.01');
  });

  it('groups thousands the Swiss way', () => {
    expect(formatChf(1234.5)).toBe("CHF 1'234.50");
    expect(formatChf(10000)).toBe("CHF 10'000.00");
  });

  it('treats a missing or broken number as zero', () => {
    expect(formatChf(NaN)).toBe('CHF 0.00');
    expect(formatChf(undefined as unknown as number)).toBe('CHF 0.00');
    expect(formatChf(-3)).toBe('CHF 0.00');
  });
});

describe('geminiUtcMonth', () => {
  it('is the UTC month, not the local one', () => {
    expect(geminiUtcMonth(Date.UTC(2026, 11, 17, 12))).toBe('2026-12');
    expect(geminiUtcMonth(Date.UTC(2026, 11, 31, 23, 59, 59))).toBe('2026-12');
    expect(geminiUtcMonth(Date.UTC(2027, 0, 1, 0, 0, 0))).toBe('2027-01');
    expect(geminiUtcMonth(Date.UTC(2026, 8, 5))).toBe('2026-09');
  });
});

describe('geminiMonthLabel', () => {
  it('names the month and year', () => {
    expect(geminiMonthLabel('2026-12', 'de')).toBe('Dezember 2026');
    expect(geminiMonthLabel('2027-01', 'en')).toBe('January 2027');
  });

  it('falls back to the key for something that is no month', () => {
    expect(geminiMonthLabel('garbage', 'de')).toBe('garbage');
  });
});

describe('geminiProgress', () => {
  it('has no progress without a limit', () => {
    expect(geminiProgress(5, 0)).toBeUndefined();
    expect(geminiProgress(5, -1)).toBeUndefined();
    expect(geminiProgress(5, NaN)).toBeUndefined();
  });

  it('keeps the bar in range', () => {
    expect(geminiProgress(12.4, 20)).toEqual({ percent: 62, fraction: 0.62 });
    expect(geminiProgress(0, 20)).toEqual({ percent: 0, fraction: 0 });
  });

  it('rounds down below the limit, so «100 %» always means reached', () => {
    expect(geminiProgress(19.92, 20)?.percent).toBe(99);
    expect(geminiProgress(19.92, 20)?.fraction).toBeCloseTo(0.996, 9);
    expect(geminiProgress(19.999, 20)?.percent).toBe(99);
    expect(geminiProgress(20, 20)?.percent).toBe(100);
  });

  it('rounds to the nearest above the limit', () => {
    expect(geminiProgress(20.2, 20)?.percent).toBe(101);
  });

  it('shows the real percent above 100 but never overfills the bar', () => {
    expect(geminiProgress(30, 20)).toEqual({ percent: 150, fraction: 1 });
    expect(geminiProgress(20, 20)).toEqual({ percent: 100, fraction: 1 });
  });
});

describe('geminiRaisedLimit', () => {
  it('is the raised limit of this month only', () => {
    expect(geminiRaisedLimit({ raisedLimitChf: 30, raisedMonth: '2026-12' }, '2026-12')).toBe(30);
    expect(geminiRaisedLimit({ raisedLimitChf: 30, raisedMonth: '2026-11' }, '2026-12')).toBeUndefined();
    expect(geminiRaisedLimit({ raisedLimitChf: 0, raisedMonth: '2026-12' }, '2026-12')).toBeUndefined();
    expect(geminiRaisedLimit({}, '2026-12')).toBeUndefined();
    expect(geminiRaisedLimit(undefined, '2026-12')).toBeUndefined();
  });
});

describe('geminiRefusedDays', () => {
  it('keeps the days of this month only', () => {
    const usage = { refusedDays: ['20261203', '20261211', '20251211'] } as Partial<GeminiUsageDoc>;
    expect(geminiRefusedDays(usage, '2026-12')).toEqual(['20261203', '20261211']);
  });

  it('copes with a missing or broken list', () => {
    expect(geminiRefusedDays(undefined, '2026-12')).toEqual([]);
    expect(geminiRefusedDays({}, '2026-12')).toEqual([]);
    expect(geminiRefusedDays({ refusedDays: [5, null, '20261201'] as unknown as string[] }, '2026-12')).toEqual(['20261201']);
  });
});

describe('geminiProjectionChf', () => {
  it('waits until the fourth day', () => {
    expect(geminiProjectionChf(3, { usdChf: 1 }, Date.UTC(2026, 11, 3))).toBeUndefined();
  });

  it('projects in CHF', () => {
    // 10 USD in 10 days of a 31-day month at 0.8 CHF
    expect(geminiProjectionChf(10, { usdChf: 0.8 }, Date.UTC(2026, 11, 10))).toBeCloseTo(24.8, 5);
    expect(geminiProjectionChf(10, undefined, Date.UTC(2026, 11, 10))).toBeCloseTo(31, 5);
  });
});

describe('geminiFeatureRows', () => {
  it('lists all five functions in order, also without data', () => {
    expect(geminiFeatureRows(undefined, undefined).map((r) => r.key)).toEqual(['receipts', 'contracts', 'assistant', 'marketing', 'webExtract']);
    expect(geminiFeatureRows({}, {}).every((r) => r.calls === 0 && r.costChf === 0 && r.withoutAi === 0)).toBe(true);
  });

  it('sums over tenants, converts to CHF and counts runs without Gemini', () => {
    const usage = {
      cells: {
        scs: { receipts: counters({ calls: 10, costUsd: 2, withoutAi: 1 }), marketing: counters({ calls: 1, costUsd: 0.5 }) },
        kring: { receipts: counters({ calls: 5, costUsd: 1, withoutAi: 2 }) },
      },
    } as Partial<GeminiUsageDoc>;
    const rows = geminiFeatureRows(usage, { usdChf: 0.5 });
    expect(rows[0]).toEqual({ key: 'receipts', calls: 15, costChf: 1.5, withoutAi: 3 });
    expect(rows[3]).toEqual({ key: 'marketing', calls: 1, costChf: 0.25, withoutAi: 0 });
    expect(rows[1].calls).toBe(0);
  });

  it('ignores a function it does not know and a cell with missing fields', () => {
    const usage = {
      cells: { scs: { future: counters({ calls: 9, costUsd: 9 }), receipts: { calls: 2 } } },
    } as unknown as Partial<GeminiUsageDoc>;
    const rows = geminiFeatureRows(usage, undefined);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ key: 'receipts', calls: 2, costChf: 0, withoutAi: 0 });
  });
});

describe('geminiTenantRows', () => {
  const usage = {
    cells: {
      scs: { receipts: counters({ calls: 4, costUsd: 1 }), assistant: counters({ calls: 1, costUsd: 1 }) },
      kring: { receipts: counters({ calls: 9, costUsd: 5 }) },
      bka: { receipts: counters({ calls: 1, costUsd: 0, withoutAi: 3 }) },
    },
  } as Partial<GeminiUsageDoc>;

  it('names the tenants and sorts the dearest first', () => {
    const rows = geminiTenantRows(usage, { usdChf: 1 }, { kring: 'Kring', scs: ' Seeclub Stäfa ' });
    expect(rows.map((r) => r.label)).toEqual(['Kring', 'Seeclub Stäfa', 'bka']);
    expect(rows[0]).toMatchObject({ key: 'kring', calls: 9, costChf: 5 });
    expect(rows[1]).toMatchObject({ key: 'scs', calls: 5, costChf: 2 });
  });

  it('is empty without data', () => {
    expect(geminiTenantRows(undefined, undefined, {})).toEqual([]);
  });
});

describe('geminiPreviousMonths', () => {
  const doc = (month: string, costUsd: number, calls: number) => ({
    month,
    usage: { costUsd, cells: { scs: { receipts: counters({ calls, costUsd }) } } } as Partial<GeminiUsageDoc>,
  });

  it('takes the months before the current one, newest first, at most 11', () => {
    const months = ['2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06', '2026-05', '2026-04', '2026-03', '2026-02', '2026-01', '2025-12', '2025-11'];
    const rows = geminiPreviousMonths([doc('2026-12', 9, 9), ...months.map((m) => doc(m, 1, 1))], '2026-12', undefined);
    expect(rows.map((r) => r.month)).toEqual(months.slice(0, 11));
  });

  it('leaves out the current month and later ones, whatever the input order', () => {
    const rows = geminiPreviousMonths([doc('2026-10', 2, 4), doc('2027-01', 1, 1), doc('2026-12', 1, 1), doc('2026-11', 3, 6)], '2026-12', { usdChf: 2 });
    expect(rows).toEqual([
      { month: '2026-11', calls: 6, costChf: 6 },
      { month: '2026-10', calls: 4, costChf: 4 },
    ]);
  });

  it('skips an id that is no month', () => {
    expect(geminiPreviousMonths([doc('claim-x', 1, 1), doc('', 1, 1)], '2026-12', undefined)).toEqual([]);
  });

  it('uses the total of the document, and the cells for the calls', () => {
    const rows = geminiPreviousMonths([{ month: '2026-11', usage: {} }], '2026-12', undefined);
    expect(rows).toEqual([{ month: '2026-11', calls: 0, costChf: 0 }]);
  });
});

describe('geminiControlErrorReason', () => {
  it('reads the reason of a precondition failure', () => {
    expect(geminiControlErrorReason({ code: 'functions/failed-precondition', details: { reason: 'amount' } })).toBe('amount');
    expect(geminiControlErrorReason({ code: 'functions/failed-precondition', details: { reason: 'limit-needed' } })).toBe('limit-needed');
  });

  it('treats the rest as other', () => {
    expect(geminiControlErrorReason({ code: 'functions/invalid-argument' })).toBe('other');
    expect(geminiControlErrorReason({ code: 'functions/failed-precondition', details: { reason: 'x' } })).toBe('other');
    expect(geminiControlErrorReason({ code: 'functions/failed-precondition' })).toBe('other');
    expect(geminiControlErrorReason(new Error('boom'))).toBe('other');
    expect(geminiControlErrorReason(undefined)).toBe('other');
    expect(geminiControlErrorReason('text')).toBe('other');
  });
});

describe('geminiDayLabel', () => {
  it('shows a StoreDate as day.month.year', () => {
    expect(geminiDayLabel('20261203')).toBe('03.12.2026');
  });

  it('shows what it cannot read as it is', () => {
    expect(geminiDayLabel('soon')).toBe('soon');
    expect(geminiDayLabel('')).toBe('');
  });
});

describe('geminiRateText', () => {
  it('shows up to four decimals without trailing zeros', () => {
    expect(geminiRateText(0.8)).toBe('0.8');
    expect(geminiRateText(0.79123456)).toBe('0.7912');
    expect(geminiRateText(1)).toBe('1');
  });
});

describe('geminiLoadState', () => {
  it('is ready with data, also from the cache', () => {
    expect(geminiLoadState(true, true)).toBe('ready');
    expect(geminiLoadState(true, false)).toBe('ready');
  });

  it('is ready for nothing only when the server said so', () => {
    expect(geminiLoadState(false, false)).toBe('ready');
  });

  it('keeps waiting when nothing came and it is only the cache', () => {
    expect(geminiLoadState(false, true)).toBe('loading');
  });
});

describe('geminiHasMonth', () => {
  it('finds the current month among the ids', () => {
    expect(geminiHasMonth(['2026-12', '2026-11'], '2026-12')).toBe(true);
    expect(geminiHasMonth(['2026-11', '2026-10'], '2026-12')).toBe(false);
    expect(geminiHasMonth([], '2026-12')).toBe(false);
  });
});

describe('geminiSettleLoad', () => {
  it('cached older months only: still loading', () => {
    expect(geminiSettleLoad('loading', geminiHasMonth(['2026-11'], '2026-12'), true)).toBe('loading');
  });

  it('a server answer without the current month is ready: the real answer is zero', () => {
    expect(geminiSettleLoad('loading', geminiHasMonth(['2026-11'], '2026-12'), false)).toBe('ready');
  });

  it('data of the current month is ready, also from the cache', () => {
    expect(geminiSettleLoad('loading', true, true)).toBe('ready');
  });

  it('a ready page stays ready when the connection drops', () => {
    expect(geminiSettleLoad('ready', false, true)).toBe('ready');
  });

  it('failed after the timeout stays failed on a cache-only answer', () => {
    expect(geminiSettleLoad('failed', false, true)).toBe('failed');
  });

  it('failed turns ready when the server answers', () => {
    expect(geminiSettleLoad('failed', false, false)).toBe('ready');
  });
});
