import { geminiLimitChf, geminiLimitReached, geminiProjectionUsd, geminiStatus, sumGeminiCells, usdToChf } from './gemini-cost.util';

const control = { budgetChf: 20, raisedLimitChf: 35, raisedMonth: '2026-12', usdChf: 0.8, manualBlock: false };

describe('gemini cost', () => {
  it('the raised limit holds for its month only', () => {
    expect(geminiLimitChf(control, '2026-12')).toBe(35);
    expect(geminiLimitChf(control, '2027-01')).toBe(20);
  });
  it('converts with the rate, 1:1 without one', () => {
    expect(usdToChf(10, control)).toBe(8);
    expect(usdToChf(10, { usdChf: 0 })).toBe(10);
    expect(usdToChf(10, undefined)).toBe(10);
  });
  it('blocks at the limit, not below', () => {
    const at = (costUsd: number) => geminiStatus({ budgetChf: 20, usdChf: 0.8 }, { costUsd }, '2026-12');
    expect(at(24.99)).toBe('active');
    expect(at(25)).toBe('budget');
  });
  it('a block by hand wins and survives the month', () => {
    expect(geminiStatus({ budgetChf: 20, manualBlock: true }, undefined, '2027-01')).toBe('manual');
  });
  it('counts only without a budget or document', () => {
    expect(geminiStatus(undefined, { costUsd: 999 }, '2026-12')).toBe('active');
    expect(geminiStatus({ budgetChf: 0 }, { costUsd: 999 }, '2026-12')).toBe('active');
  });
  it('projects from the fourth day', () => {
    expect(geminiProjectionUsd(3, Date.UTC(2026, 11, 3, 12))).toBeUndefined();
    expect(geminiProjectionUsd(10, Date.UTC(2026, 11, 10, 12))).toBeCloseTo(31);
  });
  it('sums cells by tenant or feature, dearest first, tolerating partial documents', () => {
    const c = (costUsd: number, calls = 1) => ({ calls, inputTokens: 1, cachedTokens: 0, outputTokens: 1, costUsd, withoutAi: 0 });
    const usage = { cells: { scs: { receipts: c(1), assistant: c(5) }, bka: { receipts: c(2) } } };
    expect(sumGeminiCells(usage, 'tenant').map((r) => [r.key, r.counters.costUsd])).toEqual([['scs', 6], ['bka', 2]]);
    expect(sumGeminiCells(usage, 'feature').map((r) => [r.key, r.counters.costUsd])).toEqual([['assistant', 5], ['receipts', 3]]);
    expect(sumGeminiCells(undefined, 'tenant')).toEqual([]);
  });
});

describe('geminiLimitReached', () => {
  it('is reached at the limit, not below', () => {
    expect(geminiLimitReached(19.99, 20)).toBe(false);
    expect(geminiLimitReached(20, 20)).toBe(true);
    expect(geminiLimitReached(30, 20)).toBe(true);
  });
  it('is never reached without a limit', () => {
    expect(geminiLimitReached(999, 0)).toBe(false);
    expect(geminiLimitReached(999, -1)).toBe(false);
  });
});
