import { describe, expect, it } from 'vitest';

import { ContractModel, CostEntryModel, CostEntrySource, MoneyModel } from '@okr/shared-models';

import {
  availableSegments,
  costKpis,
  chartMonths,
  costLine,
  costView,
  cycleText,
  filterBySegment,
  formatAmount,
  formatChange,
  formatChf,
  formatMonth,
  itemSeries,
  latestSync,
  monthRows,
  planOnlyMonths,
  providerAvatarKey,
  providerName,
  safeHttpsUrl,
  sortCostCards,
} from './cost-dashboard.util';
import { MonthTotal } from './cost.util';

function contract(okey: string, patch: Partial<ContractModel> = {}): ContractModel {
  const c = new ContractModel('bkg');
  c.okey = okey;
  c.name = okey;
  c.contractType = 'subscription';
  return Object.assign(c, patch);
}

function terms(patch: Partial<NonNullable<ContractModel['subscription']>> = {}): NonNullable<ContractModel['subscription']> {
  return {
    vendor: undefined, plan: '', segment: 'operational', costSource: 'manual', sourceAccountId: '',
    billingUrl: '', processorKey: '', dpaUrl: '', paymentAccountKey: '', ...patch,
  };
}

function entry(contractKey: string, month: string, amountChf: number, source: CostEntrySource = 'api', item = '', updatedAt = ''): CostEntryModel {
  const e = new CostEntryModel('bkg');
  Object.assign(e, { contractKey, month, amountChf, source, item, updatedAt, billKey: source === 'bill' ? 'b1' : '' });
  return e;
}

function total(month: string, operational: number, development = 0): MonthTotal {
  return { month, operational, development, membership: 0, marketing: 0, total: operational + development };
}

describe('costKpis', () => {
  it('takes the latest complete month and the change against the month before', () => {
    const kpis = costKpis([total('202610', 1000, 0), total('202611', 1000, 200), total('202612', 50)], '202611');
    expect(kpis).toEqual({ month: '202611', total: 1200, change: 0.2, operational: 1000, development: 200, membership: 0, marketing: 0, last12: 2200 });
  });

  it('has no change (never NaN or Infinity) when the month before cost nothing', () => {
    expect(costKpis([total('202610', 0), total('202611', 500)], '202611').change).toBeUndefined();
    expect(costKpis([], '202611')).toEqual({ month: '202611', total: 0, change: undefined, operational: 0, development: 0, membership: 0, marketing: 0, last12: 0 });
  });

  it('sums exactly the 12 complete months up to the latest one', () => {
    const totals = Array.from({ length: 14 }, (_, i) => total(`2026${String(i + 1).padStart(2, '0')}`.replace('202613', '202701').replace('202614', '202702'), 100));
    expect(costKpis(totals, '202701').last12).toBe(1200);
  });
});

describe('segments', () => {
  it('offers Marketing only once a subscription has it', () => {
    expect(availableSegments([contract('a', { subscription: terms() })])).toEqual(['operational', 'development', 'membership']);
    expect(availableSegments([contract('a', { subscription: terms({ segment: 'marketing' }) })])).toEqual(['operational', 'development', 'membership', 'marketing']);
  });

  it('filters by segment, legacy terms count as Betrieb', () => {
    const list = [contract('a'), contract('b', { subscription: terms({ segment: 'development' }) })];
    expect(filterBySegment(list, 'all')).toHaveLength(2);
    expect(filterBySegment(list, 'operational').map(c => c.okey)).toEqual(['a']);
    expect(filterBySegment(list, 'development').map(c => c.okey)).toEqual(['b']);
  });
});

describe('providerName / providerAvatarKey', () => {
  it('prefers the vendor, then the catalogue name, then the contract name', () => {
    const vendor = { key: 'g', name1: '', name2: 'Google', modelType: 'org' as const, type: '', subType: '', label: '' };
    expect(providerName(contract('a', { subscription: terms({ vendor }) }), 'Firebase')).toBe('Google');
    expect(providerName(contract('a', { subscription: terms() }), 'Firebase')).toBe('Firebase');
    expect(providerName(contract('a', { subscription: terms() }))).toBe('a');
  });

  it('uses the vendor, else the counterparty, else no key', () => {
    const avatar = { key: 'o1', name1: '', name2: 'Mailtrap', modelType: 'org' as const, type: '', subType: '', label: '' };
    expect(providerAvatarKey(contract('a', { subscription: terms({ vendor: { ...avatar, key: 'v1' } }) }))).toBe('org.v1');
    expect(providerAvatarKey(contract('a', { parties: [{ role: 'internal', avatar: { ...avatar, key: 'me' } }, { role: 'counterparty', avatar }] }))).toBe('org.o1');
    expect(providerAvatarKey(contract('a'))).toBe('');
  });
});

describe('sortCostCards', () => {
  it('sorts by cost descending with CHF 0 last', () => {
    const cards = [
      { name: 'zero', amountChf: 0 },
      { name: 'small', amountChf: 100 },
      { name: 'credit', amountChf: -50 },
      { name: 'big', amountChf: 5000 },
      { name: 'another zero', amountChf: 0 },
    ];
    expect(sortCostCards(cards).map(c => c.name)).toEqual(['big', 'small', 'credit', 'another zero', 'zero']);
  });
});

describe('formatting', () => {
  it('formats amounts, CHF, changes and months', () => {
    expect(formatAmount(9900)).toBe('99');
    expect(formatAmount(825)).toBe('8.25');
    expect(formatAmount(820)).toBe('8.20');
    expect(formatAmount(Number.NaN)).toBe('0');
    expect(formatChf(123450)).toBe("1'234.50");
    expect(formatChf(-5)).toBe('-0.05');
    expect(formatChf(Number.POSITIVE_INFINITY)).toBe('0.00');
    expect(formatChange(0.123)).toBe('+12 %');
    expect(formatChange(-0.05)).toBe('-5 %');
    expect(formatChange(undefined)).toBe('');
    expect(formatMonth('202611')).toBe('11.2026');
  });
});

describe('cycleText', () => {
  it('shows the yearly price and its monthly share (spec §7.1)', () => {
    expect(cycleText(new MoneyModel(9900, 'USD'), 'yearly', 'jährlich', 'Mt')).toBe('jährlich 99 USD → 8.25/Mt');
  });

  it('has no arrow for a monthly price and nothing without a price', () => {
    expect(cycleText(new MoneyModel(2000, 'CHF'), 'monthly', 'monatlich', 'Mt')).toBe('monatlich 20 CHF');
    expect(cycleText(undefined, 'yearly', 'jährlich', 'Mt')).toBe('');
    expect(cycleText(new MoneyModel(0, 'CHF'), 'yearly', 'jährlich', 'Mt')).toBe('');
  });

  it('spreads quarterly and one-off fees like the plan estimates', () => {
    expect(cycleText(new MoneyModel(3000, 'EUR'), 'quarterly', 'vierteljährlich', 'Mt')).toBe('vierteljährlich 30 EUR → 10/Mt');
    expect(cycleText(new MoneyModel(2500, 'USD'), 'once', 'einmalig', 'Mt')).toBe('einmalig 25 USD → 2.08/Mt');
  });
});

describe('entries of one contract', () => {
  const entries = [
    entry('a', '202610', 300, 'api', 'Cloud Firestore', '20261101020000'),
    entry('a', '202610', 100, 'api', 'Cloud Functions', '20261103020000'),
    entry('a', '202611', 500, 'bill', '', '20261202020000'),
    entry('a', '202612', 50, 'plan'),
    entry('b', '202611', 999, 'api', '', '20261205020000'),
  ];

  it('finds the latest sync of stored entries only', () => {
    expect(latestSync(entries, 'a')).toBe('20261202020000');
    expect(latestSync(entries, 'x')).toBe('');
  });

  it('builds a row per month with its sources and bills', () => {
    expect(monthRows(entries, 'a', ['202609', '202610', '202611'])).toEqual([
      { month: '202609', amountChf: 0, sources: [], billKeys: [] },
      { month: '202610', amountChf: 400, sources: ['api'], billKeys: [] },
      { month: '202611', amountChf: 500, sources: ['bill'], billKeys: ['b1'] },
    ]);
  });

  it('stacks by line item, largest first', () => {
    expect(itemSeries(entries, 'a', ['202610', '202611'])).toEqual([
      { item: '', values: [0, 500] },
      { item: 'Cloud Firestore', values: [300, 0] },
      { item: 'Cloud Functions', values: [100, 0] },
    ]);
  });

  it('marks months made only of estimates', () => {
    expect([...planOnlyMonths(entries, ['202610', '202611', '202612', '202701'])]).toEqual(['202612']);
  });
});

describe('costLine', () => {
  it('draws the current month as a separate segment from the last complete month', () => {
    const totals = [total('202610', 100), total('202611', 200), total('202612', 30)];
    expect(costLine(totals, 'total')).toEqual({ complete: [100, 200, null], current: [null, 200, 30], forecast: [] });
  });

  it('copes with a single month', () => {
    expect(costLine([total('202612', 30)], 'operational')).toEqual({ complete: [null], current: [null], forecast: [] });
  });

  it('adds the forecast months, anchored at the current month as a full month', () => {
    const totals = [total('202611', 200), total('202612', 30)];
    const forecast = [total('202612', 210), total('202701', 220), total('202702', 120)];
    expect(costLine(totals, 'total', forecast)).toEqual({
      complete: [200, null, null, null],
      current: [200, 30, null, null],
      forecast: [null, 210, 220, 120],
    });
    expect(chartMonths(totals, forecast)).toEqual(['202611', '202612', '202701', '202702']);
  });

  it('anchors at the month-to-date value when the forecast has no entry for the current month', () => {
    const totals = [total('202611', 200), total('202612', 30)];
    expect(costLine(totals, 'total', [total('202701', 220)]).forecast).toEqual([null, 30, 220]);
  });
});

describe('costView', () => {
  const contracts = [
    contract('ops', { subscription: terms({ segment: 'operational' }) }),
    contract('dev', { subscription: terms({ segment: 'development' }) }),
  ];
  const months = ['202610', '202611', '202612'];
  const entries = [entry('ops', '202610', 400), entry('ops', '202611', 1000), entry('dev', '202611', 300), entry('dev', '202612', 50)];

  it('keeps the KPIs over every segment whichever segment is selected', () => {
    const all = costView(entries, contracts, months, '202611', 'all').kpis;
    expect(all).toMatchObject({ total: 1300, operational: 1000, development: 300 });
    expect(costView(entries, contracts, months, '202611', 'operational').kpis).toEqual(all);
    expect(costView(entries, contracts, months, '202611', 'development').kpis).toEqual(all);
  });

  it('filters contracts, entries and the graph totals by segment', () => {
    const dev = costView(entries, contracts, months, '202611', 'development');
    expect(dev.contracts.map(c => c.okey)).toEqual(['dev']);
    expect(dev.entries.every(e => e.contractKey === 'dev')).toBe(true);
    expect(dev.totals.map(t => t.total)).toEqual([0, 300, 50]);
  });

  it('drops entries without a live subscription, so the segment totals add up to «Alle»', () => {
    const withOrphan = [...entries, entry('archived', '202611', 700), entry('gone', '202612', 20)];
    const all = costView(withOrphan, contracts, months, '202611', 'all');
    expect(all.entries.some(e => e.contractKey === 'archived' || e.contractKey === 'gone')).toBe(false);
    expect(all.kpis).toMatchObject({ total: 1300, operational: 1000, development: 300 });
    const ops = costView(withOrphan, contracts, months, '202611', 'operational').totals;
    const dev = costView(withOrphan, contracts, months, '202611', 'development').totals;
    expect(all.totals.map(t => t.total)).toEqual(ops.map((t, i) => t.total + dev[i].total));
    expect(all.totals.map(t => t.total)).toEqual([400, 1300, 50]);
  });
});

describe('safeHttpsUrl', () => {
  it('accepts https', () => {
    expect(safeHttpsUrl('https://console.cloud.google.com/billing')).toBe('https://console.cloud.google.com/billing');
  });

  it('rejects other schemes, empty and garbage', () => {
    for (const url of ['javascript:alert(1)', 'JavaScript:alert(1)', 'http://example.com', 'data:text/html,<script>alert(1)</script>', '', undefined, 'not a url', '//example.com']) {
      expect(safeHttpsUrl(url), String(url)).toBe('');
    }
  });
});
