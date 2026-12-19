import { describe, expect, it } from 'vitest';

import { AccountModel, LedgerBalanceCell } from '@okr/shared-models';

import { annualStatementRows, buildAnnualStatements, closedFiscalYears, StatementLabels } from './annual-accounts.util';

const account = (id: string, parentKey = ''): AccountModel => ({ okey: `a${id}`, id, name: `Konto ${id}`, parentKey, isArchived: false } as AccountModel);
const accounts = [account('1'), account('1020', 'a1'), account('2'), account('2979', 'a2'), account('3000'), account('6500'), account('9200')];
const cell = (m: number, a: string, d: number, k: number, c = ''): LedgerBalanceCell => ({ m, a, c, p: '', d, k });
const labels: StatementLabels = { totalAssets: 'TA', totalLiabilities: 'TP', totalRevenue: 'TE', totalExpense: 'TX', profit: 'Gewinn', loss: 'Verlust' };

// 2024: open result (+70); 2025: income 50, expense 80 in two Kostenstellen, closed by 9200/2979
const docs = [
  { year: 2024, cells: [cell(3, 'a1020', 100, 0), cell(3, 'a3000', 0, 100), cell(4, 'a6500', 30, 0), cell(4, 'a1020', 0, 30)] },
  { year: 2025, cells: [
    cell(1, 'a1020', 50, 80), cell(1, 'a3000', 0, 50), cell(2, 'a6500', 30, 0, 'x'), cell(2, 'a6500', 50, 0, 'y'),
  ] },
];

describe('closedFiscalYears', () => {
  it('takes locked annual periods before the running year, newest first', () => {
    expect(closedFiscalYears([
      { year: 2023, month: 0, isLocked: true }, { year: 2025, month: 0, isLocked: true }, { year: 2024, month: 0, isLocked: false },
      { year: 2022, month: 3, isLocked: true }, { year: 2021, month: 0, isLocked: true, isArchived: true }, { year: 2026, month: 0, isLocked: true }, { year: 2020 },
    ], 2026)).toEqual([2025, 2023]);
  });
});

describe('buildAnnualStatements', () => {
  it('sums the balance cumulatively and the income within the year, per account only', () => {
    const [s25, s24] = buildAnnualStatements(docs, [2025, 2024], 1);
    expect(s25).toEqual({ year: 2025, label: '2025', balance: { a1020: 40, a3000: -150, a6500: 110 }, income: { a1020: -30, a3000: -50, a6500: 80 } });
    expect(s24.balance).toEqual({ a1020: 70, a3000: -100, a6500: 30 });
  });

  it('follows a fiscal year that starts in July', () => {
    const [s] = buildAnnualStatements([{ year: 2024, cells: [cell(6, 'a3000', 0, 1), cell(7, 'a3000', 0, 2)] }, { year: 2025, cells: [cell(6, 'a3000', 0, 4), cell(7, 'a3000', 0, 8)] }], [2024], 7);
    expect(s.label).toBe('2024/25');
    expect(s.income).toEqual({ a3000: -6 });
  });
});

describe('annualStatementRows', () => {
  const [s25, s24] = buildAnnualStatements(docs, [2025, 2024], 1);
  const pick = (rows: { okey: string; name: string; current: number; previous: number }[], okey: string) => {
    const r = rows.find(x => x.okey === okey);
    return r && [r.name, r.current, r.previous];
  };

  it('lists the income statement with both years and names a loss', () => {
    const rows = annualStatementRows('income', accounts, s25, s24, [], labels);
    expect(rows.map(r => r.okey)).toEqual(['a3000', 'total-revenue', 'a6500', 'total-expense', 'year-result']);
    expect(pick(rows, 'total-expense')).toEqual(['TX', 80, 30]);
    expect(pick(rows, 'year-result')).toEqual(['Verlust', -30, 70]);
  });

  it('shows zero for the previous year when there is none', () => {
    expect(pick(annualStatementRows('income', accounts, s24, undefined, [], labels), 'year-result')).toEqual(['Gewinn', 70, 0]);
  });

  it('balances and drops the computed result once the closing entry is posted', () => {
    const closed = [{ year: 2024, cells: [...docs[0].cells, cell(12, 'a9200', 70, 0), cell(12, 'a2979', 0, 70)] }];
    const [s] = buildAnnualStatements(closed, [2024], 1);
    const rows = annualStatementRows('balance', accounts, s, undefined, ['a1'], labels);
    expect(rows.map(r => r.okey)).toEqual(['a1', 'a1020', 'total-assets', 'a2', 'total-liabilities']);
    expect(pick(rows, 'total-assets')?.[1]).toBe(70);
    expect(pick(rows, 'total-liabilities')?.[1]).toBe(70);
  });
});
