import { pickClosestRate } from '@okr/finance-exchange-rate-util';
import {
  BillingCycle,
  ContractModel,
  CostEntryModel,
  CostEntrySource,
  CostSegment,
  ExchangeRateModel,
  MoneyModel,
} from '@okr/shared-models';

/** Platform cost math (spec 1.198 §4.1). Months are 'yyyyMM' (month of use), money is integer cents. */

export interface MonthTotal {
  month: string;
  operational: number;
  development: number;
  membership: number;
  marketing: number;
  total: number;
}

/** '20261115' → '202611' */
export function monthKey(storeDate: string): string {
  return storeDate.slice(0, 6);
}

export function addMonths(month: string, n: number): string {
  const index = Number(month.slice(0, 4)) * 12 + (Number(month.slice(4, 6)) - 1) + n;
  const year = Math.floor(index / 12);
  return `${year}${String((index % 12) + 1).padStart(2, '0')}`;
}

/** Ascending, ends with endMonth. */
export function lastMonths(endMonth: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addMonths(endMonth, i - count + 1));
}

/** '202602' → '20260228' */
export function monthEndStoreDate(month: string): string {
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4, 6)), 0)).getUTCDate();
  return `${month}${String(lastDay).padStart(2, '0')}`;
}

/** A one-off fee is spread over 12 months (spec Q5). */
export function cycleMonths(cycle: BillingCycle): number {
  switch (cycle) {
    case 'monthly':
      return 1;
    case 'quarterly':
      return 3;
    default:
      return 12;
  }
}

/** Even split in cents; the remainder cent goes to the last month. */
export function splitEvenly(amountCents: number, startMonth: string, months: number): { month: string; amount: number }[] {
  const base = Math.floor(amountCents / months);
  return Array.from({ length: months }, (_, i) => ({
    month: addMonths(startMonth, i),
    amount: i === months - 1 ? amountCents - base * (months - 1) : base,
  }));
}

// ExchangeRateModel contract: 1 <currency> = rate CHF (fromCurrency = currency, toCurrency = 'CHF'), so amountChf = amount × rate.
export function toChf(amountCents: number, currency: string, rates: ExchangeRateModel[], month: string): { amountChf: number; fxRate: number } {
  if (currency === 'CHF') return { amountChf: amountCents, fxRate: 1 };
  const picked = pickClosestRate(
    rates.filter(r => r.fromCurrency === currency && r.toCurrency === 'CHF'),
    monthEndStoreDate(month),
  );
  if (!picked) throw new Error('no rate');
  return { amountChf: Math.round(amountCents * picked.rate), fxRate: picked.rate };
}

export function costEntryId(contractKey: string, month: string, source: CostEntrySource, item: string): string {
  const slug = item
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${contractKey}_${month}_${source}_${slug || 'all'}`;
}

/**
 * Drops the api entries of a contract that no longer syncs from the provider (`costSource` changed
 * away from 'api'): the nightly job stopped refreshing them, and left in place they would keep
 * winning in `effectiveEntries` and block that contract's plan estimates. Entries of a contract
 * that is not in `contracts` stay; `costView` drops those.
 */
export function dropStaleApiEntries(entries: CostEntryModel[], contracts: ContractModel[]): CostEntryModel[] {
  const notApi = new Set(contracts.filter(c => c.subscription?.costSource !== 'api').map(c => c.okey));
  return entries.filter(e => e.source !== 'api' || !notApi.has(e.contractKey));
}

/** Per contract and month a bill or manual entry beats the api entries; plan and archived entries drop out. */
export function effectiveEntries(entries: CostEntryModel[]): CostEntryModel[] {
  const live = entries.filter(e => !e.isArchived && e.source !== 'plan');
  const authoritative = new Set(live.filter(e => e.source === 'bill' || e.source === 'manual').map(e => `${e.contractKey}_${e.month}`));
  return live.filter(e => e.source !== 'api' || !authoritative.has(`${e.contractKey}_${e.month}`));
}

/** Plan estimates for months without any actual entry; never stored. A missing rate skips the estimate. */
export function planEstimates(contracts: ContractModel[], months: string[], actual: CostEntryModel[], rates: ExchangeRateModel[]): CostEntryModel[] {
  const covered = new Set(effectiveEntries(actual).map(e => `${e.contractKey}_${e.month}`));
  const result: CostEntryModel[] = [];
  for (const contract of contracts) {
    const value = contract.value;
    const cycle = contract.billingCycle as BillingCycle;
    if (!contract.subscription || !value || value.amount <= 0 || cycle === 'once') continue;
    const first = monthKey(contract.startDate);
    const endDate = contract.effectiveEndDate || contract.endDate;
    const last = endDate ? monthKey(endDate) : '';
    const monthly = Math.round(value.amount / cycleMonths(cycle));
    for (const month of months) {
      if ((first && month < first) || (last && month > last) || covered.has(`${contract.okey}_${month}`)) continue;
      try {
        const { amountChf, fxRate } = toChf(monthly, value.currency, rates, month);
        const plan = new CostEntryModel(contract.tenants[0]);
        plan.okey = costEntryId(contract.okey, month, 'plan', '');
        plan.contractKey = contract.okey;
        plan.month = month;
        plan.item = '';
        plan.amount = new MoneyModel(monthly, value.currency);
        plan.amountChf = amountChf;
        plan.fxRate = fxRate;
        plan.source = 'plan';
        result.push(plan);
      } catch {
        // no rate yet: skip the estimate
      }
    }
  }
  return result;
}

/** Notice was given or the contract has ended: it runs out at its end date. */
export function isCancelled(contract: ContractModel | undefined): boolean {
  return contract?.state === 'noticeGiven' || contract?.state === 'ended';
}

/** The date a cancelled contract ends ('' when it is not cancelled or the date is unknown). */
export function cancelledEndDate(contract: ContractModel | undefined): string {
  if (!isCancelled(contract)) return '';
  return contract?.effectiveEndDate || contract?.endDate || '';
}

/**
 * The last month a subscription is expected to cost something ('' = open-ended). A cancelled one
 * stops at its end date; a running one with auto-renewal goes on past its end date, which is only
 * the next renewal; a running one without renewal stops at its end date.
 */
export function forecastEndMonth(contract: ContractModel): string {
  const cancelledEnd = cancelledEndDate(contract);
  if (isCancelled(contract)) return cancelledEnd ? monthKey(cancelledEnd) : monthKey(contract.noticeGivenDate ?? '');
  if ((contract.autoRenewMonths ?? 0) > 0) return '';
  return contract.endDate ? monthKey(contract.endDate) : '';
}

/** Ascending, the `count` months after `month`. */
export function nextMonths(month: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addMonths(month, i + 1));
}

/**
 * The expected cost of the coming months (the dashed forecast of the trend graph), never stored.
 * Per subscription and month: the plan price spread over its cycle (as in `planEstimates`); a
 * subscription whose cost comes from the provider's API uses its last complete month instead, when
 * that is known. A month after `forecastEndMonth` (the cancellations) or before the start costs nothing.
 * A one-off fee and a missing exchange rate give no forecast.
 */
export function forecastEntries(contracts: ContractModel[], months: string[], actual: CostEntryModel[], latestMonth: string, rates: ExchangeRateModel[]): CostEntryModel[] {
  const lastActual = new Map<string, number>();
  for (const e of effectiveEntries(actual)) {
    if (e.month === latestMonth) lastActual.set(e.contractKey, (lastActual.get(e.contractKey) ?? 0) + e.amountChf);
  }
  const result: CostEntryModel[] = [];
  for (const contract of contracts) {
    if (!contract.subscription) continue;
    const first = monthKey(contract.startDate ?? '');
    const last = forecastEndMonth(contract);
    const value = contract.value;
    const cycle = contract.billingCycle as BillingCycle;
    const fromApi = contract.subscription.costSource === 'api' ? lastActual.get(contract.okey) : undefined;
    const hasPlan = !!value && value.amount > 0 && cycle !== 'once' && !!cycle;
    if (fromApi === undefined && !hasPlan) continue;
    for (const month of months) {
      if ((first && month < first) || (last && month > last)) continue;
      const entry = new CostEntryModel(contract.tenants[0]);
      entry.okey = costEntryId(contract.okey, month, 'plan', 'forecast');
      entry.contractKey = contract.okey;
      entry.month = month;
      entry.item = '';
      entry.source = 'plan';
      if (fromApi !== undefined) {
        entry.amount = new MoneyModel(fromApi, 'CHF');
        entry.amountChf = fromApi;
        entry.fxRate = 1;
      } else if (value) {
        const monthly = Math.round(value.amount / cycleMonths(cycle));
        try {
          const { amountChf, fxRate } = toChf(monthly, value.currency, rates, month);
          entry.amount = new MoneyModel(monthly, value.currency);
          entry.amountChf = amountChf;
          entry.fxRate = fxRate;
        } catch {
          continue; // no rate yet: skip the forecast
        }
      }
      result.push(entry);
    }
  }
  return result;
}

export function segmentOf(contract: ContractModel | undefined): CostSegment {
  return contract?.subscription?.segment ?? 'operational';
}

export function monthlyTotals(entries: CostEntryModel[], contracts: ContractModel[], months: string[]): MonthTotal[] {
  const byKey = new Map(contracts.map(c => [c.okey, c]));
  const totals = new Map<string, MonthTotal>(months.map(m => [m, { month: m, operational: 0, development: 0, membership: 0, marketing: 0, total: 0 }]));
  for (const e of entries) {
    const t = totals.get(e.month);
    if (!t) continue;
    t[segmentOf(byKey.get(e.contractKey))] += e.amountChf;
    t.total += e.amountChf;
  }
  return months.map(m => totals.get(m) as MonthTotal);
}

export function contractTotal(entries: CostEntryModel[], contractKey: string, month: string): number {
  return entries.filter(e => e.contractKey === contractKey && e.month === month).reduce((sum, e) => sum + e.amountChf, 0);
}

export function topDrivers(
  entries: CostEntryModel[],
  contracts: ContractModel[],
  month: string,
  n: number,
): { contractKey: string; amountChf: number; share: number }[] {
  const perContract = new Map<string, number>();
  for (const e of entries) {
    if (e.month === month) perContract.set(e.contractKey, (perContract.get(e.contractKey) ?? 0) + e.amountChf);
  }
  const total = monthlyTotals(entries, contracts, [month])[0].total;
  return [...perContract.entries()]
    .map(([contractKey, amountChf]) => ({ contractKey, amountChf, share: total > 0 ? amountChf / total : 0 }))
    .sort((a, b) => b.amountChf - a.amountChf)
    .slice(0, n);
}

/** Catalogue processors that no live subscription points to. */
export function missingProcessors(catalogueKeys: readonly string[], contracts: ContractModel[]): string[] {
  const used = new Set(contracts.filter(c => !c.isArchived).map(c => c.subscription?.processorKey).filter(Boolean));
  return catalogueKeys.filter(k => !used.has(k));
}

/** The month before today's. */
export function latestCompleteMonth(todayStoreDate: string): string {
  return addMonths(monthKey(todayStoreDate), -1);
}
