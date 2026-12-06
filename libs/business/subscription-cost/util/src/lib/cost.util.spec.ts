import { describe, expect, it } from 'vitest';
import { ContractModel, CostEntryModel, ExchangeRateModel, SubscriptionTerms } from '@okr/shared-models';
import {
  addMonths,
  contractTotal,
  costEntryId,
  cycleMonths,
  dropStaleApiEntries,
  effectiveEntries,
  lastMonths,
  latestCompleteMonth,
  missingProcessors,
  monthEndStoreDate,
  monthKey,
  monthlyTotals,
  planEstimates,
  segmentOf,
  splitEvenly,
  toChf,
  topDrivers,
} from './cost.util';

function entry(p: Partial<CostEntryModel>): CostEntryModel {
  return Object.assign(new CostEntryModel('t'), { okey: 'e', month: '202611', amountChf: 100, source: 'api', ...p });
}

function contractWith(p: { key?: string; segment?: SubscriptionTerms['segment']; processorKey?: string } & Partial<ContractModel> = {}): ContractModel {
  const { key = 'c1', segment = 'operational', processorKey = '', ...rest } = p;
  const c = new ContractModel('t');
  c.okey = key;
  c.subscription = { segment, processorKey } as SubscriptionTerms;
  return Object.assign(c, rest);
}

function rate(date: string, value: number, cur = 'EUR'): ExchangeRateModel {
  return Object.assign(new ExchangeRateModel('t'), { fromCurrency: cur, toCurrency: 'CHF', rate: value, date });
}

describe('month helpers', () => {
  it('monthKey cuts the store date', () => expect(monthKey('20261115')).toBe('202611'));
  it('rolls months over the year', () => expect(addMonths('202612', 1)).toBe('202701'));
  it('subtracts months', () => expect(addMonths('202601', -2)).toBe('202511'));
  it('lastMonths is ascending and ends with endMonth', () => expect(lastMonths('202602', 3)).toEqual(['202512', '202601', '202602']));
  it('month end of February in a non-leap year', () => expect(monthEndStoreDate('202602')).toBe('20260228'));
  it('month end of February in a leap year', () => expect(monthEndStoreDate('202402')).toBe('20240229'));
  it('cycle months', () => {
    expect(['monthly', 'quarterly', 'yearly', 'once'].map(c => cycleMonths(c as never))).toEqual([1, 3, 12, 12]);
  });
  it('latest complete month is the month before today', () => expect(latestCompleteMonth('20261206')).toBe('202611'));
  it('latest complete month rolls back over the year', () => expect(latestCompleteMonth('20270105')).toBe('202612'));
});

describe('splitEvenly', () => {
  it('splits 9900 over 12 months, remainder on the last', () => {
    const parts = splitEvenly(9900, '202603', 12);
    expect(parts.map(p => p.month)).toEqual(lastMonths('202702', 12));
    expect(parts[0].amount).toBe(825);
    expect(parts.reduce((s, p) => s + p.amount, 0)).toBe(9900);
  });
  it('puts the remainder cent on the last month', () => {
    expect(splitEvenly(1000, '202601', 3).map(p => p.amount)).toEqual([333, 333, 334]);
  });
});

describe('toChf', () => {
  it('CHF converts at rate 1', () => expect(toChf(1234, 'CHF', [], '202611')).toEqual({ amountChf: 1234, fxRate: 1 }));
  it('uses the closest earlier rate (1 EUR = 0.94 CHF)', () => {
    const rates = [rate('20261127', 0.94), rate('20261202', 0.5), rate('20261130', 2, 'USD')];
    expect(toChf(1000, 'EUR', rates, '202611')).toEqual({ amountChf: 940, fxRate: 0.94 });
  });
  it('throws when no rate exists on or before month end', () => {
    expect(() => toChf(100, 'USD', [], '202611')).toThrow('no rate');
    expect(() => toChf(100, 'EUR', [rate('20261201', 0.94)], '202611')).toThrow('no rate');
  });
  it('ignores an inverted rate doc (CHF to EUR)', () => {
    const inverted = Object.assign(new ExchangeRateModel('t'), { fromCurrency: 'CHF', toCurrency: 'EUR', rate: 1.06, date: '20261127' });
    expect(() => toChf(1000, 'EUR', [inverted], '202611')).toThrow('no rate');
  });
});

describe('costEntryId', () => {
  it('builds stable ids', () => expect(costEntryId('c1', '202611', 'api', 'Cloud Firestore')).toBe('c1_202611_api_cloud-firestore'));
  it('falls back to all', () => expect(costEntryId('c1', '202611', 'bill', '')).toBe('c1_202611_bill_all'));
  it('trims dashes', () => expect(costEntryId('c1', '202611', 'api', ' --A/B-- ')).toBe('c1_202611_api_a-b'));
});

describe('effectiveEntries', () => {
  it('a bill hides the api entries of the same contract and month', () => {
    const out = effectiveEntries([
      entry({ okey: 'a1', source: 'api' }),
      entry({ okey: 'a2', source: 'api' }),
      entry({ okey: 'b', source: 'bill' }),
    ]);
    expect(out.map(e => e.okey)).toEqual(['b']);
  });
  it('api entries of other months and contracts stay', () => {
    const out = effectiveEntries([
      entry({ okey: 'b', source: 'bill' }),
      entry({ okey: 'a', source: 'api', month: '202610' }),
      entry({ okey: 'x', source: 'api', contractKey: 'c2' }),
    ]);
    expect(out.map(e => e.okey).sort()).toEqual(['a', 'b', 'x']);
  });
  it('manual wins over api, bill and manual coexist, plan and archived drop', () => {
    const out = effectiveEntries([
      entry({ okey: 'a', source: 'api' }),
      entry({ okey: 'm', source: 'manual' }),
      entry({ okey: 'b', source: 'bill' }),
      entry({ okey: 'p', source: 'plan', month: '202601' }),
      entry({ okey: 'z', source: 'bill', month: '202602', isArchived: true }),
    ]);
    expect(out.map(e => e.okey).sort()).toEqual(['b', 'm']);
  });
});

describe('dropStaleApiEntries', () => {
  const withSource = (key: string, costSource: SubscriptionTerms['costSource']) => {
    const c = contractWith({ key });
    c.subscription = { ...c.subscription, costSource } as SubscriptionTerms;
    return c;
  };

  it('drops the api entries of a contract that no longer syncs from the provider, keeps the rest', () => {
    const contracts = [withSource('api', 'api'), withSource('manual', 'manual')];
    const out = dropStaleApiEntries([
      entry({ okey: 'keep-api', contractKey: 'api', source: 'api' }),
      entry({ okey: 'stale', contractKey: 'manual', source: 'api' }),
      entry({ okey: 'bill', contractKey: 'manual', source: 'bill' }),
      entry({ okey: 'unknown', contractKey: 'gone', source: 'api' }),
    ], contracts);
    expect(out.map(e => e.okey)).toEqual(['keep-api', 'bill', 'unknown']);
  });

  it('lets the plan estimate fill a month the stale api entry used to cover', () => {
    const c = withSource('c1', 'manual');
    Object.assign(c, { billingCycle: 'monthly', startDate: '20260101', value: { amount: 1000, currency: 'CHF', periodicity: 'monthly' } });
    const stale = [entry({ contractKey: 'c1', month: '202611', source: 'api' })];
    expect(planEstimates([c], ['202611'], stale, [])).toEqual([]);
    expect(planEstimates([c], ['202611'], dropStaleApiEntries(stale, [c]), []).map(p => p.amountChf)).toEqual([1000]);
  });
});

describe('planEstimates', () => {
  const eur = rate('20261130', 0.9);
  function yearly(p: Partial<ContractModel> = {}): ContractModel {
    return contractWith({ billingCycle: 'yearly', startDate: '20260101', value: { amount: 9900, currency: 'USD', periodicity: 'yearly' } as never, ...p });
  }
  const usd = rate('20260101', 1, 'USD');

  it('only fills months without actual entries', () => {
    const plans = planEstimates([yearly()], ['202610', '202611'], [entry({ source: 'bill', contractKey: 'c1', month: '202611' })], [usd]);
    expect(plans.map(p => p.month)).toEqual(['202610']);
    expect(plans[0]).toMatchObject({ source: 'plan', item: '', contractKey: 'c1', amountChf: 825, okey: 'c1_202610_plan_all' });
  });
  it('skips months before the start date and after the end date', () => {
    const plans = planEstimates([yearly({ startDate: '20261115', endDate: '20261215' })], ['202610', '202611', '202612', '202701'], [], [usd]);
    expect(plans.map(p => p.month)).toEqual(['202611', '202612']);
  });
  it('no plan estimate for value 0, a once cycle or a non-subscription', () => {
    const zero = yearly({ value: { amount: 0, currency: 'USD', periodicity: 'yearly' } as never });
    const once = yearly({ billingCycle: 'once' });
    const none = yearly();
    none.subscription = undefined;
    expect(planEstimates([zero, once, none], ['202611'], [], [usd])).toEqual([]);
  });
  it('skips an estimate whose rate is missing', () => {
    expect(planEstimates([yearly()], ['202611'], [], [])).toEqual([]);
    expect(planEstimates([yearly()], ['202611'], [], [eur])).toEqual([]);
  });
});

describe('totals', () => {
  const contracts = [
    contractWith({ key: 'c1', segment: 'operational' }),
    contractWith({ key: 'c2', segment: 'development' }),
    contractWith({ key: 'c3', segment: 'marketing' }),
  ];
  const entries = [
    entry({ okey: '1', contractKey: 'c1', amountChf: 300 }),
    entry({ okey: '2', contractKey: 'c2', amountChf: 200 }),
    entry({ okey: '3', contractKey: 'c3', amountChf: 100 }),
    entry({ okey: '4', contractKey: 'gone', amountChf: 50 }),
    entry({ okey: '5', contractKey: 'c1', amountChf: 70, month: '202610' }),
  ];
  it('segmentOf defaults to operational', () => {
    expect(segmentOf(undefined)).toBe('operational');
    expect(segmentOf(contractWith({ segment: 'marketing' }))).toBe('marketing');
    expect(segmentOf(new ContractModel('t'))).toBe('operational');
  });
  it('segment totals and total', () => {
    const [oct, nov, dec] = monthlyTotals(entries, contracts, ['202610', '202611', '202612']);
    expect(oct).toEqual({ month: '202610', operational: 70, development: 0, marketing: 0, total: 70 });
    expect(nov).toEqual({ month: '202611', operational: 350, development: 200, marketing: 100, total: 650 });
    expect(dec.total).toBe(0);
  });
  it('contractTotal sums one contract and month', () => {
    expect(contractTotal(entries, 'c1', '202611')).toBe(300);
    expect(contractTotal(entries, 'c1', '202610')).toBe(70);
  });
  it('top drivers sorted desc with share of the month total', () => {
    const top = topDrivers(entries, contracts, '202611', 3);
    expect(top.map(t => t.contractKey)).toEqual(['c1', 'c2', 'c3']);
    expect(top[0].share).toBeCloseTo(300 / 650);
    expect(top.reduce((s, t) => s + t.share, 0)).toBeLessThanOrEqual(1);
  });
  it('top drivers of an empty month is empty', () => expect(topDrivers(entries, contracts, '202601', 3)).toEqual([]));
});

describe('missingProcessors', () => {
  it('lists catalogue keys no subscription points to', () => {
    expect(missingProcessors(['firebase', 'sentry'], [contractWith({ processorKey: 'firebase' })])).toEqual(['sentry']);
  });
  it('ignores archived contracts and contracts without subscription', () => {
    const archived = contractWith({ processorKey: 'sentry', isArchived: true });
    const plain = new ContractModel('t');
    expect(missingProcessors(['sentry'], [archived, plain])).toEqual(['sentry']);
  });
});
