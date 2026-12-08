import { describe, expect, it } from 'vitest';
import { mergeSources, monthRange, totalsByMonth } from './user-history.logic';

const v = (tenantId: string, period: string, totalUsers: number) => ({ tenantId, period, totalUsers });

describe('monthRange', () => {
  it('ends at the given month, ascending', () => {
    expect(monthRange('202612', 3)).toEqual(['202610', '202611', '202612']);
  });
  it('crosses the year boundary', () => {
    expect(monthRange('202602', 4)).toEqual(['202511', '202512', '202601', '202602']);
  });
});

describe('totalsByMonth', () => {
  const months = ['202610', '202611', '202612'];
  it('carries a tenant forward', () => {
    expect(totalsByMonth([v('A', '202610', 10)], months)).toEqual([10, 10, 10]);
  });
  it('does not count a tenant before its first value', () => {
    expect(totalsByMonth([v('A', '202610', 10), v('B', '202611', 5)], months)).toEqual([10, 15, 15]);
  });
  it('takes a newer value over the carried one', () => {
    expect(totalsByMonth([v('A', '202610', 10), v('A', '202612', 12)], months)).toEqual([10, 10, 12]);
  });
});

describe('mergeSources', () => {
  it('counts a tenant once per month, billing wins', () => {
    const merged = mergeSources([v('A', '202611', 20)], [v('A', '202611', 18), v('B', '202611', 3)]);
    expect(totalsByMonth(merged, ['202611'])).toEqual([23]);
  });
});
