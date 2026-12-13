import { describe, expect, it } from 'vitest';
import { ProspectModel } from '@okr/shared-models';
import { EFFORT_TOTAL_KEY, effortChartData, effortHoursOf, isHiddenProspect, nextMonth } from './prospect-effort.util';

function prospect(okey: string, name: string, hours?: Record<string, number>, cost?: Record<string, number>): ProspectModel {
  const p = new ProspectModel('kring');
  p.okey = okey;
  p.name = name;
  if (hours) p.effortHours = hours; else delete (p as Partial<ProspectModel>).effortHours;
  if (cost) p.effortCost = cost; else delete (p as Partial<ProspectModel>).effortCost;
  return p;
}

describe('prospect-effort.util', () => {
  it('nextMonth rolls over the year', () => {
    expect(nextMonth('202611')).toBe('202612');
    expect(nextMonth('202612')).toBe('202701');
  });

  it('isHiddenProspect only matches the total', () => {
    expect(isHiddenProspect({ okey: EFFORT_TOTAL_KEY })).toBe(true);
    expect(isHiddenProspect({ okey: 'abc' })).toBe(false);
  });

  it('effortHoursOf coalesces a legacy doc', () => {
    expect(effortHoursOf(prospect('a', 'A'))).toEqual({});
  });

  it('returns empty data without effort', () => {
    expect(effortChartData([prospect('a', 'A')], 'Total')).toEqual({ months: [], series: [], estimatedCount: 0 });
  });

  it('fills month gaps, puts the total first and counts estimated months', () => {
    const data = effortChartData([
      prospect('a', 'A', { '202609': 2, '202611': 3 }, { '202611': 40 }),
      prospect(EFFORT_TOTAL_KEY, 'ignored', { '202609': 10, '202610': 20, '202611': 30 }, { '202610': 100 }),
      prospect('b', 'B'),
    ], 'Total');
    expect(data.months).toEqual(['202609', '202610', '202611']);
    expect(data.estimatedCount).toBe(1);
    expect(data.series.map(s => s.name)).toEqual(['Total', 'A']);
    expect(data.series[1].hours).toEqual([2, 0, 3]);
    expect(data.series[1].cost).toEqual([0, 0, 40]);
    expect(data.series[0].isTotal).toBe(true);
  });
});
