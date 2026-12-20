import { describe, expect, it } from 'vitest';

import { AccountModel, BookingLineModel, BookingModel, BudgetLineModel, MoneyModel } from '@okr/shared-models';

import {
  accountClass, accountForest, ALL_COST_CENTERS, allExpandedKeys, projectBudgetSummary, withProjectAllocations, bookingsByAccount, buildProjectResultRows, buildReportRows, buildSplitProjectResult, effectiveCostCenterSelection, defaultExpandedKeys, fiscalYear, fiscalYearOf, filterLinesByCostCenter, filterLinesByDimension, NO_COST_CENTER, reportToCsv, reportToTable, signedBalance, sumLinesByAccount, totalForClasses, yearResult,
} from './report.util';

function account(okey: string, id: string, name: string, parentKey = '', type = 'leaf'): AccountModel {
  return { ...new AccountModel('t1'), okey, id, name, parentKey, type, accountingTenantId: 'acc' };
}
function booking(okey: string, date: string, status = 'posted'): BookingModel {
  return { okey, date, status } as unknown as BookingModel;
}
function line(bookingKey: string, accountKey: string, debit: number, credit: number): BookingLineModel {
  return {
    ...new BookingLineModel('t1', 'acc'), bookingKey, accountKey,
    debitAmount: debit ? new MoneyModel(debit, 'CHF') : undefined,
    creditAmount: credit ? new MoneyModel(credit, 'CHF') : undefined,
  };
}

// a minimal Swiss chart: root → Aktiven(1) → Flüssige Mittel(100) → Kasse(1000), Bank(1020);
// Passiven(2) → Eigenkapital(28) → Kapital(2800); Ertrag(3) → Beiträge(3000); Aufwand(6) → Miete(6000)
const CHART: AccountModel[] = [
  account('root', '', 'Kontoplan', '', 'root'),
  account('a1', '1', 'Aktiven', 'root', 'group'),
  account('a100', '100', 'Flüssige Mittel', 'a1', 'group'),
  account('a1000', '1000', 'Kasse', 'a100'),
  account('a1020', '1020', 'Bank', 'a100'),
  account('a2', '2', 'Passiven', 'root', 'group'),
  account('a28', '28', 'Eigenkapital', 'a2', 'group'),
  account('a2800', '2800', 'Kapital', 'a28'),
  account('a3', '3', 'Ertrag', 'root', 'group'),
  account('a3000', '3000', 'Beiträge', 'a3'),
  account('a6', '6', 'Aufwand', 'root', 'group'),
  account('a6000', '6000', 'Miete', 'a6'),
];

describe('accountClass', () => {
  it('classifies by the first digit of the account number', () => {
    expect(accountClass('1020')).toBe('assets');
    expect(accountClass('2800')).toBe('liabilities');
    expect(accountClass('3000')).toBe('revenue');
    expect(accountClass('4000')).toBe('expense');
    expect(accountClass('5000')).toBe('expense');
    expect(accountClass('6900')).toBe('expense');
    expect(accountClass('7000')).toBe('result');
    expect(accountClass('8500')).toBe('result');
    expect(accountClass('9100')).toBe('result');
    expect(accountClass('')).toBe('other');
    expect(accountClass('CH12 0077')).toBe('other');
  });
});

describe('fiscalYear', () => {
  it('is the calendar year when the fiscal year starts in January', () => {
    expect(fiscalYear(2025, 1)).toEqual({ year: 2025, from: '20250101', to: '20251231', label: '2025' });
  });
  it('spans two calendar years otherwise and is labelled by both', () => {
    expect(fiscalYear(2025, 7)).toEqual({ year: 2025, from: '20250701', to: '20260630', label: '2025/26' });
    expect(fiscalYear(2025, 2)).toEqual({ year: 2025, from: '20250201', to: '20260131', label: '2025/26' });
  });
  it('assigns a date to its fiscal year', () => {
    expect(fiscalYearOf('20250315', 1)).toBe(2025);
    expect(fiscalYearOf('20250315', 7)).toBe(2024);
    expect(fiscalYearOf('20250701', 7)).toBe(2025);
    expect(fiscalYearOf('', 1)).toBe(0);
  });
});

describe('sumLinesByAccount', () => {
  const bookings = [booking('b1', '20250110'), booking('b2', '20250620'), booking('b3', '20251231'), booking('b4', '20260105'), booking('b5', '20250301', 'draft')];
  const lines = [
    line('b1', 'a1020', 50000, 0), line('b1', 'a3000', 0, 50000),      // Beitrag 500.00
    line('b2', 'a6000', 12000, 0), line('b2', 'a1020', 0, 12000),      // Miete 120.00
    line('b3', 'a1000', 1000, 0), line('b3', 'a1020', 0, 1000),        // Bezug 10.00
    line('b4', 'a6000', 12000, 0), line('b4', 'a1020', 0, 12000),      // Miete next year
    line('b5', 'a6000', 99999, 0), line('b5', 'a1020', 0, 99999),      // draft: ignored
    line('orphan', 'a6000', 77777, 0),                                 // booking missing: ignored
  ];

  it('sums debit and credit per account for posted bookings inside the range', () => {
    const m = sumLinesByAccount(lines, bookings, '20250101', '20251231');
    expect(m.get('a1020')).toEqual({ debit: 50000, credit: 13000 });
    expect(m.get('a6000')).toEqual({ debit: 12000, credit: 0 });
    expect(m.get('a1000')).toEqual({ debit: 1000, credit: 0 });
    expect(m.get('a3000')).toEqual({ debit: 0, credit: 50000 });
  });

  it('a range up to a date is cumulative (balance sheet), a range within a year is not', () => {
    expect(sumLinesByAccount(lines, bookings, '', '20261231').get('a6000')).toEqual({ debit: 24000, credit: 0 });
    expect(sumLinesByAccount(lines, bookings, '20260101', '20261231').get('a6000')).toEqual({ debit: 12000, credit: 0 });
  });
});

describe('signedBalance', () => {
  it('shows assets and expenses debit-positive, everything else credit-positive', () => {
    expect(signedBalance('assets', { debit: 500, credit: 200 })).toBe(300);
    expect(signedBalance('expense', { debit: 500, credit: 200 })).toBe(300);
    expect(signedBalance('liabilities', { debit: 200, credit: 500 })).toBe(300);
    expect(signedBalance('revenue', { debit: 200, credit: 500 })).toBe(300);
    expect(signedBalance('result', { debit: 200, credit: 500 })).toBe(300);
  });
});

describe('buildReportRows', () => {
  const current = new Map([['a1020', { debit: 50000, credit: 13000 }], ['a1000', { debit: 1000, credit: 0 }], ['a3000', { debit: 0, credit: 50000 }], ['a6000', { debit: 12000, credit: 0 }]]);
  const previous = new Map([['a1020', { debit: 10000, credit: 0 }], ['a3000', { debit: 0, credit: 10000 }]]);

  it('renders the requested classes as an indented tree with group subtotals', () => {
    const rows = buildReportRows(CHART, ['assets', 'liabilities'], current, previous, ['a1', 'a100', 'a2', 'a28'], true);
    expect(rows.map(r => [r.id, r.depth, r.kind, r.current, r.previous])).toEqual([
      ['1', 0, 'group', 38000, 10000],
      ['100', 1, 'group', 38000, 10000],
      ['1000', 2, 'account', 1000, 0],
      ['1020', 2, 'account', 37000, 10000],
      ['2', 0, 'group', 0, 0],
      ['28', 1, 'group', 0, 0],
      ['2800', 2, 'account', 0, 0],
    ]);
  });

  it('hides rows that are zero in both years unless asked to show them', () => {
    const rows = buildReportRows(CHART, ['assets', 'liabilities'], current, previous, ['a1', 'a100', 'a2', 'a28'], false);
    expect(rows.map(r => r.id)).toEqual(['1', '100', '1000', '1020']);
  });

  it('collapses a group that is not expanded but keeps its subtotal', () => {
    const rows = buildReportRows(CHART, ['assets'], current, previous, ['a1'], true);
    expect(rows.map(r => [r.id, r.hasChildren, r.isExpanded])).toEqual([['1', true, true], ['100', true, false]]);
    expect(rows[1].current).toBe(38000);
  });

  it('orders siblings by account number', () => {
    const shuffled = [...CHART].reverse();
    const rows = buildReportRows(shuffled, ['assets'], current, previous, ['a1', 'a100'], true);
    expect(rows.map(r => r.id)).toEqual(['1', '100', '1000', '1020']);
  });

  it('ignores archived accounts and charts', () => {
    const withArchived = [...CHART, { ...account('old', '1', 'Alt', 'root', 'group'), isArchived: true }];
    const rows = buildReportRows(withArchived, ['assets'], current, previous, [], true);
    expect(rows.map(r => r.okey)).toEqual(['a1']);
  });

  it('totals and year result', () => {
    expect(totalForClasses(CHART, ['assets'], current)).toBe(38000);
    expect(totalForClasses(CHART, ['liabilities'], current)).toBe(0);
    expect(totalForClasses(CHART, ['expense'], current)).toBe(12000);
    expect(yearResult(CHART, current)).toBe(38000);   // 500.00 revenue − 120.00 expense
    expect(yearResult(CHART, previous)).toBe(10000);
  });
});

describe('defaultExpandedKeys', () => {
  it('opens the class groups and their direct children, never leaves', () => {
    expect(defaultExpandedKeys(CHART)).toEqual(['a1', 'a100', 'a2', 'a28', 'a3', 'a6']);
    expect(defaultExpandedKeys(CHART, 1)).toEqual(['a1', 'a2', 'a3', 'a6']);
  });
});

describe('reportToCsv', () => {
  it('writes one line per row with amounts in francs and a semicolon separator', () => {
    const rows = buildReportRows(CHART, ['expense'], new Map([['a6000', { debit: 12050, credit: 0 }]]), new Map(), ['a6'], true);
    const csv = reportToCsv(rows, ['Konto', 'Bezeichnung', '2025', '2024']);
    expect(csv.split('\n')).toEqual([
      'Konto;Bezeichnung;2025;2024',
      '6;Aufwand;120.50;0.00',
      '6000;Miete;120.50;0.00',
    ]);
  });

  it('escapes a name containing the separator or quotes', () => {
    const rows = buildReportRows([account('x', '6000', 'Miete; "Büro"', '')], ['expense'], new Map(), new Map(), [], true);
    expect(reportToCsv(rows, ['a', 'b', 'c', 'd']).split('\n')[1]).toBe('6000;"Miete; ""Büro""";0.00;0.00');
  });
});

describe('allExpandedKeys', () => {
  it('opens every level, also below the default depth', () => {
    const deep = [account('a', '1', 'Aktiven'), account('b', '10', 'Umlauf', 'a'), account('c', '100', 'Flüssige Mittel', 'b'), account('d', '1000', 'Kasse', 'c')];
    const amounts = new Map([['d', { debit: 100, credit: 0 }]]);
    expect(allExpandedKeys(deep)).toEqual(['a', 'b', 'c']);
    expect(buildReportRows(deep, ['assets'], amounts, new Map(), defaultExpandedKeys(deep), false).map(r => r.id)).not.toContain('1000');
    expect(buildReportRows(deep, ['assets'], amounts, new Map(), allExpandedKeys(deep), false).map(r => r.id)).toEqual(['1', '10', '100', '1000']);
  });
});

describe('reportToTable', () => {
  const rows = buildReportRows(CHART, ['expense'], new Map([['a6000', { debit: 12050, credit: 0 }]]), new Map(), ['a6'], true);

  it('writes both years when there is a previous one', () => {
    expect(reportToTable(rows, { account: 'Konto', name: 'Bezeichnung', current: '2025', previous: '2024' })).toEqual([
      ['Konto', 'Bezeichnung', '2025', '2024'], ['6', 'Aufwand', '120.50', '0.00'], ['6000', 'Miete', '120.50', '0.00'],
    ]);
  });

  it('leaves the previous-year column out for the first closed year', () => {
    expect(reportToTable(rows, { account: 'Konto', name: 'Bezeichnung', current: '2025' })).toEqual([
      ['Konto', 'Bezeichnung', '2025'], ['6', 'Aufwand', '120.50'], ['6000', 'Miete', '120.50'],
    ]);
  });
});

describe('filterLinesByCostCenter', () => {
  const cl = (accountKey: string, debit: number, costCenterKey?: string): BookingLineModel =>
    ({ ...line('b1', accountKey, debit, 0), costCenterKey }) as BookingLineModel;
  const lines = [cl('a6000', 700, 'cc-jun'), cl('a6000', 500, 'cc-reg'), cl('a6000', 200, ''), cl('a6000', 100, undefined)];
  const amounts = (ls: BookingLineModel[]): (number | undefined)[] => ls.map(l => l.debitAmount?.amount);
  const sum = (ls: BookingLineModel[]): number => ls.reduce((s, l) => s + (l.debitAmount?.amount ?? 0), 0);

  it('all = unfiltered', () => expect(filterLinesByCostCenter(lines, ALL_COST_CENTERS, new Set())).toHaveLength(4));
  it('subtree keeps only lines of the subtree', () =>
    expect(amounts(filterLinesByCostCenter(lines, 'cc-sport', new Set(['cc-sport', 'cc-jun', 'cc-reg'])))).toEqual([700, 500]));
  it('bucket keeps empty and missing keys', () =>
    expect(amounts(filterLinesByCostCenter(lines, NO_COST_CENTER, new Set()))).toEqual([200, 100]));
  it('leaves + bucket sum to the total', () => {
    const parts = sum(filterLinesByCostCenter(lines, 'cc-jun', new Set(['cc-jun'])))
      + sum(filterLinesByCostCenter(lines, 'cc-reg', new Set(['cc-reg'])))
      + sum(filterLinesByCostCenter(lines, NO_COST_CENTER, new Set()));
    expect(parts).toBe(sum(lines));
  });
});

describe('filterLinesByDimension', () => {
  const pl = (debit: number, projectKey?: string): BookingLineModel =>
    ({ ...line('b1', 'a6000', debit, 0), projectKey }) as BookingLineModel;
  const lines = [pl(10, 'p1'), pl(20, 'p2'), pl(30, ''), pl(40, undefined)];
  const amounts = (ls: BookingLineModel[]): (number | undefined)[] => ls.map(l => l.debitAmount?.amount);

  it('keeps lines whose projectKey is in the set', () =>
    expect(amounts(filterLinesByDimension(lines, 'projectKey', new Set(['p1'])))).toEqual([10]));
  it('excludes a legacy line without projectKey for { p1 }', () =>
    expect(filterLinesByDimension([pl(40, undefined)], 'projectKey', new Set(['p1']))).toEqual([]));
  it('treats a missing value as empty', () =>
    expect(amounts(filterLinesByDimension(lines, 'projectKey', new Set(['']))) ).toEqual([30, 40]));
  it('filters by costCenterKey too', () =>
    expect(filterLinesByDimension([{ ...pl(1), costCenterKey: 'c' } as BookingLineModel], 'costCenterKey', new Set(['c']))).toHaveLength(1));
});

describe('effectiveCostCenterSelection', () => {
  const options = [ALL_COST_CENTERS, 'cc-jun', NO_COST_CENTER];
  it('disabled -> all', () => expect(effectiveCostCenterSelection('cc-jun', false, options)).toBe(ALL_COST_CENTERS));
  it('unknown key -> all', () => expect(effectiveCostCenterSelection('cc-gone', true, options)).toBe(ALL_COST_CENTERS));
  it('valid key is kept', () => expect(effectiveCostCenterSelection('cc-jun', true, options)).toBe('cc-jun'));
  it('bucket kept when listed', () => expect(effectiveCostCenterSelection(NO_COST_CENTER, true, options)).toBe(NO_COST_CENTER));
  it('bucket dropped when not listed', () => expect(effectiveCostCenterSelection(NO_COST_CENTER, true, [ALL_COST_CENTERS])).toBe(ALL_COST_CENTERS));
});

describe('buildProjectResultRows', () => {
  const chart = [...CHART, account('a4', '4', 'Aufwand Material', 'root', 'group'), account('a4000', '4000', 'Material', 'a4'),
    account('a7', '7', 'Übriger Erfolg', 'root', 'group'), account('a7000', '7000', 'Nebenertrag', 'a7')];
  const labels = { income: 'Einnahmen', expense: 'Ausgaben', profit: 'Gewinn', loss: 'Verlust' };
  const lines = [line('b1', 'a3000', 0, 1000), line('b1', 'a4000', 300, 0), line('b1', 'a7000', 0, 50), line('b1', 'a1020', 750, 0)];
  const amounts = sumLinesByAccount(lines, [booking('b1', '20250601')], '', '');

  it('nets revenue + übriger Erfolg - expense, the same as yearResult', () => {
    const { rows, net } = buildProjectResultRows(chart, amounts, labels);
    expect(net).toBe(yearResult(chart, amounts));
    expect(net).toBe(1000 + 50 - 300);
    const last = rows[rows.length - 1];
    expect(last).toMatchObject({ kind: 'result', name: 'Gewinn', current: 750 });
  });
  it('lists the class 7 account and names a negative net Verlust', () => {
    const { rows, net } = buildProjectResultRows(chart, sumLinesByAccount([line('b1', 'a4000', 300, 0)], [booking('b1', '20250601')], '', ''), labels);
    expect(net).toBe(-300);
    expect(rows[rows.length - 1].name).toBe('Verlust');
    const withOther = buildProjectResultRows(chart, amounts, labels).rows;
    expect(withOther.some(r => r.id === '7000' && r.current === 50)).toBe(true);
  });
});

describe('bookingsByAccount', () => {
  const b = (okey: string, date: string, bookingNo: number, title: string, status = 'posted'): BookingModel =>
    ({ okey, date, bookingNo, title, status }) as unknown as BookingModel;
  const bookings = [b('b2', '20250902', 7, 'Einkauf'), b('b1', '20250901', 5, 'Einnahmen'), b('b3', '20250903', 9, 'Entwurf', 'draft')];
  const lines = [
    line('b1', 'a6000', 0, 1000), line('b1', 'a1020', 1000, 0),
    line('b2', 'a6000', 300, 0), line('b2', 'a6000', 200, 0), line('b2', 'a1020', 0, 500),
    line('b3', 'a6000', 999, 0), line('b1', 'a3000', 0, 400),
  ];
  const result = bookingsByAccount(lines, bookings, CHART);

  it('lists posted bookings per account, oldest first, summing lines of one booking', () => {
    expect(result.get('a6000')).toEqual([
      { bookingKey: 'b1', date: '20250901', bookingNo: 5, title: 'Einnahmen', amount: -1000 },
      { bookingKey: 'b2', date: '20250902', bookingNo: 7, title: 'Einkauf', amount: 500 },
    ]);
  });
  it('signs like the report row: revenue credit-positive', () => {
    expect(result.get('a3000')).toEqual([{ bookingKey: 'b1', date: '20250901', bookingNo: 5, title: 'Einnahmen', amount: 400 }]);
  });
  it('adds up to the report value of the account', () => {
    const amounts = sumLinesByAccount(lines, bookings.filter(x => x.status === 'posted'), '', '');
    const total = (result.get('a6000') ?? []).reduce((s, r) => s + r.amount, 0);
    expect(total).toBe(signedBalance('expense', amounts.get('a6000')));
  });
});

describe('buildSplitProjectResult', () => {
  const b = (okey: string, date: string, bookingNo: number, title: string, status = 'posted'): BookingModel =>
    ({ okey, date, bookingNo, title, status }) as unknown as BookingModel;
  // slowUp: receipts and costs both on 3000; plus a plain cost on 6000 and a draft that must not count
  const bookings = [b('in1', '20260501', 1, 'Startgelder'), b('out1', '20260502', 2, 'Zelt'), b('out2', '20260503', 3, 'Miete'),
    b('mix', '20260504', 4, 'Umbuchung'), b('draft', '20260505', 5, 'Entwurf', 'draft')];
  const lines = [
    line('in1', 'a3000', 0, 5000), line('in1', 'a1020', 5000, 0),
    line('out1', 'a3000', 1200, 0), line('out1', 'a1020', 0, 1200),
    line('out2', 'a6000', 800, 0), line('out2', 'a1020', 0, 800),
    line('mix', 'a3000', 300, 0), line('mix', 'a3000', 0, 100), line('mix', 'a1020', 0, 200),   // nets to a 200 debit
    line('draft', 'a6000', 999, 0),
  ];
  const labels = { income: 'Einnahmen', expense: 'Ausgaben', net: 'Gewinn/Verlust' };
  const result = buildSplitProjectResult(CHART, lines, bookings, labels);

  it('shows an account booked both ways under both headings, all amounts positive', () => {
    expect(result.rows.map(r => [r.okey, r.current])).toEqual([
      ['total-income', 5000], ['income:a3', 5000], ['income:a3000', 5000],
      ['total-expense', 2200], ['expense:a3', 1400], ['expense:a3000', 1400], ['expense:a6', 800], ['expense:a6000', 800],
      ['project-result', 2800],
    ]);
    expect(result.rows.every(r => r.current >= 0)).toBe(true);
  });
  it('keeps the class-based net', () => {
    const amounts = sumLinesByAccount(lines, bookings, '', '');
    expect(result.net).toBe(yearResult(CHART, amounts));
  });
  it('nets each booking per account before choosing the side, and lists the bookings per side', () => {
    expect(result.details.get('income:a3000')?.map(r => [r.bookingKey, r.amount])).toEqual([['in1', 5000]]);
    expect(result.details.get('expense:a3000')?.map(r => [r.bookingKey, r.amount])).toEqual([['out1', 1200], ['mix', 200]]);
    expect(result.details.has('expense:a1020')).toBe(false);
  });
  it('nests accounts below the heading and names the net', () => {
    expect(result.rows.find(r => r.okey === 'income:a3000')?.depth).toBe(2);
    expect(result.rows[result.rows.length - 1].name).toBe('Gewinn/Verlust');
  });
});

describe('accountForest', () => {
  const a = (okey: string, id: string, parentKey = ''): AccountModel => ({ ...new AccountModel('scs'), okey, id, name: okey, parentKey });
  it('returns classified top-level nodes with their class inherited down the tree', () => {
    const forest = accountForest([a('root', ''), a('g3', '3', 'root'), a('l3400', '3400', 'g3'), a('g4', '4', 'root'), a('l4010', '4010', 'g4')]);
    expect(forest.map(n => [n.account.okey, n.cls])).toEqual([['g3', 'revenue'], ['g4', 'expense']]);
    expect(forest[1].children.map(c => [c.account.okey, c.cls])).toEqual([['l4010', 'expense']]);
  });
});

describe('filterLinesByCostCenter (generic)', () => {
  const bl = (okey: string, costCenterKey: string): BudgetLineModel =>
    ({ ...new BudgetLineModel('scs', 'scs', 'v1'), okey, costCenterKey, accountKey: 'a', amount: new MoneyModel(100, 'CHF') });
  const lines = [bl('x', 'k1'), bl('y', ''), bl('z', 'k2')];
  it('filters budget lines like booking lines', () => {
    expect(filterLinesByCostCenter(lines, '', new Set()).map(l => l.okey)).toEqual(['x', 'y', 'z']);
    expect(filterLinesByCostCenter(lines, NO_COST_CENTER, new Set()).map(l => l.okey)).toEqual(['y']);
    expect(filterLinesByCostCenter(lines, 'k1', new Set(['k1'])).map(l => l.okey)).toEqual(['x']);
  });
  it('treats a missing key as empty', () => {
    const legacy = [{ okey: 'old' } as { okey: string; costCenterKey?: string }];
    expect(filterLinesByCostCenter(legacy, NO_COST_CENTER, new Set()).map(l => l.okey)).toEqual(['old']);
  });
});

describe('projectBudgetSummary (1.65 D25)', () => {
  const acc = [account('a3', '3000', 'Ertrag'), account('a4', '4000', 'Aufwand')];
  const bks = [booking('b1', '20260301'), booking('b2', '20250601'), booking('b3', '20260401', 'draft')];
  const pl = (bk: string, a: string, d: number, c: number, projectKey: string) => ({ ...line(bk, a, d, c), projectKey });
  const lines = [pl('b1', 'a3', 0, 50000, 'pr1'), pl('b2', 'a4', 30000, 0, 'pr1'), pl('b3', 'a4', 9999, 0, 'pr1'), pl('b1', 'a4', 1000, 0, 'pr2')];
  it('actuals over all years (posted only) against the budgets; difference and percent per row', () => {
    const r = projectBudgetSummary('pr1', 60000, 25000, lines, bks, acc);
    expect(r.revenue).toEqual({ budget: 60000, actual: 50000, diff: -10000, used: 83 });
    expect(r.expense).toEqual({ budget: 25000, actual: 30000, diff: 5000, used: 120 });
    expect(r.net).toEqual({ budget: 35000, actual: 20000, diff: -15000, used: 57 });
  });
  it('no budget = percent undefined, not 0', () => {
    const r = projectBudgetSummary('pr2', 0, 0, lines, bks, acc);
    expect(r.expense).toEqual({ budget: 0, actual: 1000, diff: 1000, used: undefined });
  });
});

describe('withProjectAllocations (D26)', () => {
  const acc = [account('a3', '3000', 'Ertrag'), account('a4', '4000', 'Aufwand')];
  const bks = [booking('b1', '20260301')];
  const lines = [line('b1', 'a3', 0, 50000), line('b1', 'a4', 30000, 0)];
  const base = buildSplitProjectResult(acc, lines, bks, { income: 'Einnahmen', expense: 'Ausgaben', net: 'Ergebnis' });
  const alloc = [{ key: 'allocation:u1', side: 'expense' as const, title: 'Umlage Clubhaus', actual: 4000 }];
  const r = withProjectAllocations(base, alloc);
  it('adds the row at the end of its side and adjusts the side heading and the net', () => {
    const keys = r.rows.map(x => x.okey);
    expect(keys.indexOf('allocation:u1')).toBe(keys.indexOf('project-result') - 1);
    expect(r.rows.find(x => x.okey === 'total-expense')?.current).toBe(34000);
    expect(r.rows.find(x => x.okey === 'project-result')?.current).toBe(16000);
    expect([r.income, r.expense, r.net]).toEqual([50000, 34000, 16000]);
  });
  it('no allocations = unchanged; an allocation on an empty side still shows', () => {
    expect(withProjectAllocations(base, [])).toEqual(base);
    const onlyRevenue = withProjectAllocations(base, [{ key: 'allocation:u2', side: 'revenue', title: 'Anteil', actual: -1000 }]);
    expect(onlyRevenue.income).toBe(49000);
    expect(onlyRevenue.rows.map(x => x.okey).indexOf('allocation:u2')).toBe(onlyRevenue.rows.map(x => x.okey).indexOf('total-expense') - 1);
  });
  it('projectBudgetSummary includes the allocations in the Ist', () => {
    const pl = [{ ...line('b1', 'a4', 1000, 0), projectKey: 'pr1' }];
    expect(projectBudgetSummary('pr1', 0, 2000, pl, bks, acc, alloc).expense).toMatchObject({ actual: 5000, budget: 2000 });
  });
});
