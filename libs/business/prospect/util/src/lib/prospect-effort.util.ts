import { ProspectModel } from '@okr/shared-models';

/**
 * `okey` of the hidden prospect that carries the effort of all work together (all projects, the
 * platform itself included). It never shows in the list, the board or the counts — only as the
 * «Total» line of the effort chart. Same value as `TOTAL_KEY` in `scripts/effort-collect.mjs`.
 */
export const EFFORT_TOTAL_KEY = 'effort-total';

/**
 * First month (`yyyyMM`) measured from the Claude Code session logs. Earlier months are estimates
 * derived from git commits (see `scripts/effort-collect.mjs`). Same value as `LOG_START` there.
 */
export const EFFORT_LOG_START = '202610';

/** True for prospects that exist only to carry data and never show as a lead. */
export function isHiddenProspect(p: Pick<ProspectModel, 'okey'>): boolean {
  return p.okey === EFFORT_TOTAL_KEY;
}

/** `effortHours`, coalesced for legacy docs that predate the field. */
export function effortHoursOf(p: Partial<Pick<ProspectModel, 'effortHours'>>): Record<string, number> {
  return p.effortHours ?? {};
}

/** `effortCost`, coalesced for legacy docs that predate the field. */
export function effortCostOf(p: Partial<Pick<ProspectModel, 'effortCost'>>): Record<string, number> {
  return p.effortCost ?? {};
}

export interface EffortSeries {
  key: string;
  name: string;
  isTotal: boolean;
  /** one value per month of `EffortChartData.months` (0 where nothing was recorded) */
  hours: number[];
  cost: number[];
}

export interface EffortChartData {
  /** `yyyyMM`, ascending, without gaps, from the first to the last month with any effort */
  months: string[];
  /** the total first, then the prospects by descending total hours */
  series: EffortSeries[];
  /** how many leading months are estimates (before `EFFORT_LOG_START`) */
  estimatedCount: number;
}

/** `yyyyMM` + 1 month. */
export function nextMonth(month: string): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(4, 6));
  return m === 12 ? `${y + 1}01` : `${y}${String(m + 1).padStart(2, '0')}`;
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Builds the chart data from every prospect that has any effort recorded. */
export function effortChartData(prospects: ProspectModel[], totalName: string): EffortChartData {
  const withEffort = prospects.filter(p => Object.keys(effortHoursOf(p)).length + Object.keys(effortCostOf(p)).length > 0);
  const all = withEffort.flatMap(p => [...Object.keys(effortHoursOf(p)), ...Object.keys(effortCostOf(p))])
    .filter(m => /^\d{6}$/.test(m)).sort();
  if (all.length === 0) return { months: [], series: [], estimatedCount: 0 };

  const months: string[] = [];
  for (let m = all[0]; m <= all[all.length - 1]; m = nextMonth(m)) months.push(m);

  const series = withEffort.map(p => {
    const h = effortHoursOf(p);
    const c = effortCostOf(p);
    return {
      key: p.okey,
      name: isHiddenProspect(p) ? totalName : p.name,
      isTotal: isHiddenProspect(p),
      hours: months.map(m => round(h[m] ?? 0, 1)),
      cost: months.map(m => round(c[m] ?? 0, 0)),
    };
  });
  const sum = (s: EffortSeries) => s.hours.reduce((a, b) => a + b, 0);
  series.sort((a, b) => Number(b.isTotal) - Number(a.isTotal) || sum(b) - sum(a));

  return { months, series, estimatedCount: months.filter(m => m < EFFORT_LOG_START).length };
}
