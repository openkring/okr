import { BillingCycle, ContractModel, CostEntryModel, CostEntrySource, CostSegment, MoneyModel } from '@okr/shared-models';

import { addMonths, cycleMonths, monthlyTotals, MonthTotal, segmentOf } from './cost.util';

/** View helpers of the «Plattformkosten» dashboard (spec 1.198 §7.1). Money is integer cents. */

export type CostSegmentFilter = 'all' | CostSegment;

export interface CostKpis {
  month: string;
  total: number;
  /** Fraction against the month before (0.12 = +12 %); undefined when that month cost nothing. */
  change: number | undefined;
  operational: number;
  development: number;
  membership: number;
  marketing: number;
  /** The 12 complete months up to and including `month`. */
  last12: number;
}

export interface CostCard {
  contractKey: string;
  name: string;
  /** The contract's own name when it differs from `name` (two subscriptions of one provider). */
  subtitle: string;
  avatarKey: string;
  segment: CostSegment;
  plan: string;
  amountChf: number;
  /** Only plan estimates make up the amount. */
  isEstimate: boolean;
  /** Notice was given or the contract ended (the card is drawn red). */
  isCancelled: boolean;
  /** The view date the cancelled contract ends; '' when it is not cancelled or unknown. */
  endDate: string;
}

/** A grey card: a catalogue processor without a subscription (spec §6.3). */
export interface MissingCostCard {
  processorKey: string;
  name: string;
}

export interface CostDriver {
  contractKey: string;
  name: string;
  amountChf: number;
  share: number;
}

/** What the detail panel shows for the selected card (spec §7.1). */
export interface CostDetail {
  card: CostCard;
  contractKey: string;
  plan: string;
  cycle: string;
  currency: string;
  source: string;
  lastSync: string;
  billingUrl: string;
  /** '' shows «kein DPA erfasst». */
  dpaUrl: string;
  /** The months of the bar chart (12 complete months). */
  months: string[];
  items: CostItemSeries[];
  /** Newest first, current month included. */
  rows: CostMonthRow[];
}

export interface CostMonthRow {
  month: string;
  amountChf: number;
  sources: CostEntrySource[];
  billKeys: string[];
}

export interface CostItemSeries {
  item: string;
  values: number[];
}

export interface CostLine {
  /** Complete months; null at the current month. */
  complete: (number | null)[];
  /** Only the last complete month and the current month: the dashed month-to-date segment. */
  current: (number | null)[];
  /** The expected cost: the current month as a full month, then the coming months (dotted). Empty without a forecast. */
  forecast: (number | null)[];
}

const ZERO_TOTAL = (month: string): MonthTotal => ({ month, operational: 0, development: 0, membership: 0, marketing: 0, total: 0 });

export function costKpis(totals: MonthTotal[], latestMonth: string): CostKpis {
  const byMonth = new Map(totals.map(t => [t.month, t]));
  const latest = byMonth.get(latestMonth) ?? ZERO_TOTAL(latestMonth);
  const previous = byMonth.get(addMonths(latestMonth, -1)) ?? ZERO_TOTAL(latestMonth);
  const first = addMonths(latestMonth, -11);
  const last12 = totals.filter(t => t.month >= first && t.month <= latestMonth).reduce((sum, t) => sum + t.total, 0);
  return {
    month: latestMonth,
    total: latest.total,
    change: previous.total > 0 ? (latest.total - previous.total) / previous.total : undefined,
    operational: latest.operational,
    development: latest.development,
    membership: latest.membership,
    marketing: latest.marketing,
    last12,
  };
}

/** Betrieb, Entwicklung and Mitgliedschaften always; Marketing once a subscription has it. */
export function availableSegments(contracts: ContractModel[]): CostSegment[] {
  const segments: CostSegment[] = ['operational', 'development', 'membership'];
  if (contracts.some(c => segmentOf(c) === 'marketing')) segments.push('marketing');
  return segments;
}

export function filterBySegment(contracts: ContractModel[], segment: CostSegmentFilter): ContractModel[] {
  return segment === 'all' ? contracts : contracts.filter(c => segmentOf(c) === segment);
}

/** Card title: the vendor org, else the catalogue entry of the processor, else the contract's own name. */
export function providerName(contract: ContractModel, catalogueName = ''): string {
  const vendor = contract.subscription?.vendor;
  const vendorName = vendor ? `${vendor.name1 ?? ''} ${vendor.name2 ?? ''}`.trim() : '';
  return vendorName || catalogueName || contract.name;
}

/** `modelType.key` for the avatar pipe: the vendor, else the counterparty; '' shows the default icon. */
export function providerAvatarKey(contract: ContractModel): string {
  const vendor = contract.subscription?.vendor;
  if (vendor?.key) return `${vendor.modelType}.${vendor.key}`;
  const party = (contract.parties ?? []).find(p => p.role === 'counterparty' && !!p.avatar?.key);
  return party ? `${party.avatar.modelType}.${party.avatar.key}` : '';
}

/** Cost descending, CHF 0 last, then by name. */
export function sortCostCards<T extends { amountChf: number; name: string }>(cards: T[]): T[] {
  return [...cards].sort((a, b) => {
    const zeroA = a.amountChf === 0 ? 1 : 0;
    const zeroB = b.amountChf === 0 ? 1 : 0;
    return zeroA - zeroB || b.amountChf - a.amountChf || a.name.localeCompare(b.name);
  });
}

/** 9900 → '99', 825 → '8.25', 820 → '8.20'. */
export function formatAmount(cents: number): string {
  const value = Number.isFinite(cents) ? cents : 0;
  return value % 100 === 0 ? String(value / 100) : (value / 100).toFixed(2);
}

/** 123450 → "1'234.50" (Swiss grouping, always two decimals). */
export function formatChf(cents: number): string {
  const value = Number.isFinite(cents) ? cents : 0;
  const [whole, fraction] = (Math.abs(value) / 100).toFixed(2).split('.');
  return `${value < 0 ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, "'")}.${fraction}`;
}

/** 0.123 → '+12 %', -0.05 → '-5 %'. */
export function formatChange(change: number | undefined): string {
  if (change === undefined || !Number.isFinite(change)) return '';
  const pct = Math.round(change * 100);
  return `${pct > 0 ? '+' : ''}${pct} %`;
}

/** '202611' → '11.2026' */
export function formatMonth(month: string): string {
  return month.length === 6 ? `${month.slice(4, 6)}.${month.slice(0, 4)}` : month;
}

/**
 * The billing cycle as text, e.g. «jährlich 99 USD → 8.25/Mt» (spec §7.1). The labels are the
 * translated cycle name and the «Mt» unit. A monthly price has no arrow; no price gives ''.
 */
export function cycleText(value: MoneyModel | undefined, cycle: string, cycleLabel: string, perMonthLabel: string): string {
  if (!value || !(value.amount > 0)) return '';
  const price = `${cycleLabel} ${formatAmount(value.amount)} ${value.currency}`.trim();
  if (cycle === 'monthly' || !isBillingCycle(cycle)) return price;
  const monthly = Math.round(value.amount / cycleMonths(cycle));
  return `${price} → ${formatAmount(monthly)}/${perMonthLabel}`;
}

export function isBillingCycle(cycle: string): cycle is BillingCycle {
  return cycle === 'monthly' || cycle === 'quarterly' || cycle === 'yearly' || cycle === 'once';
}

/** The newest `updatedAt` of the stored entries of a contract; '' when it was never synced. */
export function latestSync(entries: CostEntryModel[], contractKey: string): string {
  return entries
    .filter(e => e.contractKey === contractKey && e.source !== 'plan' && !!e.updatedAt)
    .reduce((max, e) => (e.updatedAt > max ? e.updatedAt : max), '');
}

/** One row per month (in `months` order) with the sum and the sources behind it. */
export function monthRows(entries: CostEntryModel[], contractKey: string, months: string[]): CostMonthRow[] {
  return months.map(month => {
    const own = entries.filter(e => e.contractKey === contractKey && e.month === month);
    return {
      month,
      amountChf: own.reduce((sum, e) => sum + e.amountChf, 0),
      sources: [...new Set(own.map(e => e.source))],
      billKeys: [...new Set(own.map(e => e.billKey).filter(Boolean))],
    };
  });
}

/** Per line item one series over `months` (for the stacked bars), largest item first. */
export function itemSeries(entries: CostEntryModel[], contractKey: string, months: string[]): CostItemSeries[] {
  const index = new Map(months.map((m, i) => [m, i]));
  const byItem = new Map<string, number[]>();
  for (const e of entries) {
    const i = index.get(e.month);
    if (e.contractKey !== contractKey || i === undefined) continue;
    const values = byItem.get(e.item) ?? months.map(() => 0);
    values[i] += e.amountChf;
    byItem.set(e.item, values);
  }
  const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
  return [...byItem.entries()]
    .map(([item, values]) => ({ item, values }))
    .sort((a, b) => sum(b.values) - sum(a.values) || a.item.localeCompare(b.item));
}

/**
 * Splits one line of the trend graph: the complete months solid, and the current month as a
 * separate dashed segment from the last complete month (spec §12 Q7). The current month is the
 * last entry of `totals`.
 *
 * `forecast` (ascending) adds the coming months after it. A forecast entry for the current month
 * itself is not a new point on the axis: it anchors the forecast line there, as the expected full
 * month (the month-to-date value is usually far lower). All three arrays cover `totals` plus the
 * forecast months beyond them.
 */
export function costLine(totals: MonthTotal[], field: keyof Omit<MonthTotal, 'month'>, forecast: MonthTotal[] = []): CostLine {
  const last = totals.length - 1;
  const currentMonth = totals[last]?.month ?? '';
  const ahead = forecast.filter(f => f.month > currentMonth);
  const anchor = forecast.find(f => f.month === currentMonth);
  const pad = ahead.map(() => null);
  return {
    complete: [...totals.map((t, i) => (i === last ? null : t[field])), ...pad],
    current: [...totals.map((t, i) => (i >= last - 1 && last >= 1 ? t[field] : null)), ...pad],
    forecast: ahead.length === 0 ? [] : [
      ...totals.map((t, i) => (i === last ? (anchor ?? t)[field] : null)),
      ...ahead.map(f => f[field]),
    ],
  };
}

/** The months of the trend graph's axis: the shown months plus the forecast months after the last. */
export function chartMonths(totals: MonthTotal[], forecast: MonthTotal[]): string[] {
  const currentMonth = totals[totals.length - 1]?.month ?? '';
  return [...totals.map(t => t.month), ...forecast.filter(f => f.month > currentMonth).map(f => f.month)];
}

/** Months whose amount is made only of plan estimates (drawn lighter). */
export function planOnlyMonths(entries: CostEntryModel[], months: string[]): Set<string> {
  const result = new Set<string>();
  for (const month of months) {
    const own = entries.filter(e => e.month === month);
    if (own.length > 0 && own.every(e => e.source === 'plan')) result.add(month);
  }
  return result;
}

/** The URL when it is a valid https URL, else ''. Guards hrefs on custom elements Angular does not sanitize. */
export function safeHttpsUrl(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).protocol === 'https:' ? url : '';
  } catch {
    return '';
  }
}

export interface CostView {
  /** The subscriptions of the selected segment. */
  contracts: ContractModel[];
  /** The effective entries of those subscriptions. */
  entries: CostEntryModel[];
  /** Monthly totals of the selected segment (the graph). */
  totals: MonthTotal[];
  /** Always over every segment: the KPI row ignores the segment filter. */
  kpis: CostKpis;
}

/**
 * What the dashboard draws for a segment. `allEntries` is the effective list (actual + plan) of all
 * subscriptions; `contracts` are the live (loaded, non-archived) subscriptions. Entries of any other
 * contract are dropped everywhere, so the segment totals always add up to «Alle». The graph, top 3
 * and cards follow the segment; the KPIs never do.
 */
export function costView(allEntries: CostEntryModel[], contracts: ContractModel[], months: string[], latestMonth: string, segment: CostSegmentFilter): CostView {
  const liveKeys = new Set(contracts.map(c => c.okey));
  const liveEntries = allEntries.filter(e => liveKeys.has(e.contractKey));
  const viewContracts = filterBySegment(contracts, segment);
  const keys = new Set(viewContracts.map(c => c.okey));
  const entries = segment === 'all' ? liveEntries : liveEntries.filter(e => keys.has(e.contractKey));
  return {
    contracts: viewContracts,
    entries,
    totals: monthlyTotals(entries, contracts, months),
    kpis: costKpis(monthlyTotals(liveEntries, contracts, months), latestMonth),
  };
}
