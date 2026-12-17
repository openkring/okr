import { GEMINI_FEATURES, GeminiControlDoc, GeminiFeature, GeminiUsageDoc } from '@okr/shared-models';
import {
  DateFormat, convertDateFormatToString, geminiProjectionUsd, sumGeminiCells, usdToChf,
} from '@okr/shared-util-core';

/** The highest amount the server accepts, as budget or as raised limit. */
export const GEMINI_MAX_CHF = 10_000;

/** How many earlier months «Frühere Monate» shows. */
export const GEMINI_PREVIOUS_MONTHS = 11;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

// whole part with or without Swiss thousands marks, then at most two decimals after a point or a comma
const AMOUNT = /^(\d{1,3}(?:['’]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/;

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * The typed text of a franc amount as a number: `25`, `25,5`, `25.50`, `1'000`, with spaces around and an optional
 * «CHF» before or after. Undefined for everything else, also for 0 and for more than {@link GEMINI_MAX_CHF}.
 */
export function parseChfAmount(text: string): number | undefined {
  if (typeof text !== 'string') return undefined;
  let rest = text.trim();
  if (/^chf/i.test(rest)) rest = rest.slice(3).trim();
  else if (/chf$/i.test(rest)) rest = rest.slice(0, -3).trim();
  const match = AMOUNT.exec(rest);
  if (!match) return undefined;
  const value = Number(`${match[1].replace(/['’]/g, '')}.${match[2] ?? '0'}`);
  return value > 0 && value <= GEMINI_MAX_CHF ? value : undefined;
}

/** «CHF 12.40»; a cost above 0 that rounds to nothing is «< CHF 0.01». */
export function formatChf(amount: number): string {
  const value = num(amount) > 0 ? num(amount) : 0;
  const cents = Math.round(value * 100);
  if (value > 0 && cents === 0) return '< CHF 0.01';
  const whole = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  return `CHF ${whole}.${String(cents % 100).padStart(2, '0')}`;
}

/** The UTC month (yyyy-mm) of an instant: the month the functions count in. */
export function geminiUtcMonth(nowMs: number): string {
  const day = convertDateFormatToString(new Date(nowMs).toISOString().slice(0, 19), DateFormat.IsoDateTime, DateFormat.StoreDate);
  return `${day.slice(0, 4)}-${day.slice(4, 6)}`;
}

/** «Dezember 2026»; the key itself for something that is not a month. */
export function geminiMonthLabel(month: string, locale: string): string {
  if (!MONTH.test(month)) return month;
  const [year, mon] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(Date.UTC(year, mon - 1, 1));
}

/** The share of the limit used. Undefined without a limit. `fraction` is for the bar and never above 1. */
export function geminiProgress(costChf: number, limitChf: number): { percent: number; fraction: number } | undefined {
  if (!(limitChf > 0) || !Number.isFinite(limitChf)) return undefined;
  const ratio = num(costChf) / limitChf;
  // below the limit round down: «100 %» must mean reached; the epsilon keeps 0.62 * 100 from landing on 61
  const percent = ratio < 1 ? Math.floor(ratio * 100 + 1e-9) : Math.round(ratio * 100);
  return { percent, fraction: Math.min(1, ratio) };
}

/** The limit raised for this month, if there is one. */
export function geminiRaisedLimit(control: Partial<GeminiControlDoc> | undefined, month: string): number | undefined {
  const raised = num(control?.raisedLimitChf);
  return control?.raisedMonth === month && raised > 0 ? raised : undefined;
}

/** The days (StoreDates) of this month on which Google refused requests. */
export function geminiRefusedDays(usage: Partial<GeminiUsageDoc> | undefined, month: string): string[] {
  const prefix = month.replace('-', '');
  const days: unknown = usage?.refusedDays;
  return Array.isArray(days) ? days.filter((day): day is string => typeof day === 'string' && day.startsWith(prefix)) : [];
}

/** Month-end projection in CHF; undefined before the 4th. */
export function geminiProjectionChf(costUsd: number, control: Partial<GeminiControlDoc> | undefined, nowMs: number): number | undefined {
  const usd = geminiProjectionUsd(num(costUsd), nowMs);
  return usd === undefined ? undefined : usdToChf(usd, control);
}

export interface GeminiFeatureRow {
  key: GeminiFeature;
  calls: number;
  costChf: number;
  withoutAi: number;
}

/** All functions in the order of GEMINI_FEATURES, also those without a single call. */
export function geminiFeatureRows(usage: Partial<GeminiUsageDoc> | undefined, control: Partial<GeminiControlDoc> | undefined): GeminiFeatureRow[] {
  const sums = new Map(sumGeminiCells(usage, 'feature').map((s) => [s.key, s.counters]));
  return GEMINI_FEATURES.map((key) => {
    const sum = sums.get(key);
    return { key, calls: num(sum?.calls), costChf: usdToChf(num(sum?.costUsd), control), withoutAi: num(sum?.withoutAi) };
  });
}

export interface GeminiTenantRow {
  key: string;
  label: string;
  calls: number;
  costChf: number;
  withoutAi: number;
}

/** One row per tenant with data, the dearest first. `names` maps a tenant id to what the tenant is called. */
export function geminiTenantRows(
  usage: Partial<GeminiUsageDoc> | undefined,
  control: Partial<GeminiControlDoc> | undefined,
  names: Record<string, string | undefined>,
): GeminiTenantRow[] {
  return sumGeminiCells(usage, 'tenant').map(({ key, counters }) => ({
    key,
    label: names[key]?.trim() || key,
    calls: num(counters.calls),
    costChf: usdToChf(num(counters.costUsd), control),
    withoutAi: num(counters.withoutAi),
  }));
}

export interface GeminiMonthRow {
  month: string;
  calls: number;
  costChf: number;
}

/** The months before `currentMonth` that have a document, newest first. `month` is the document id. */
export function geminiPreviousMonths(
  docs: readonly { month: string; usage: Partial<GeminiUsageDoc> }[],
  currentMonth: string,
  control: Partial<GeminiControlDoc> | undefined,
): GeminiMonthRow[] {
  return docs
    .filter((d) => MONTH.test(d.month) && d.month < currentMonth)
    .sort((a, b) => (a.month < b.month ? 1 : -1))
    .slice(0, GEMINI_PREVIOUS_MONTHS)
    .map(({ month, usage }) => ({
      month,
      calls: sumGeminiCells(usage, 'feature').reduce((total, s) => total + num(s.counters.calls), 0),
      costChf: usdToChf(num(usage.costUsd), control),
    }));
}

/** What `updateGeminiControl` says about a refusal: the amount is not allowed, or the limit is reached. */
export function geminiControlErrorReason(err: unknown): 'amount' | 'limit-needed' | 'other' {
  const { code, details } = (err ?? {}) as { code?: unknown; details?: { reason?: unknown } };
  if (code !== 'functions/failed-precondition') return 'other';
  return details?.reason === 'amount' || details?.reason === 'limit-needed' ? details.reason : 'other';
}

/** A StoreDate as «03.12.2026»; what cannot be read stays as it is. */
export function geminiDayLabel(storeDate: string): string {
  try {
    return convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.ViewDate);
  } catch {
    return storeDate;
  }
}

/** The exchange rate with up to four decimals. */
export function geminiRateText(rate: number): string {
  return String(Number(num(rate).toFixed(4)));
}

/**
 * What a read says for the page. A missing document or an empty list that comes only from the local cache is not an
 * answer (offline, cold start): keep waiting for the server. Data from the cache may be shown.
 */
export function geminiLoadState(hasData: boolean, fromCache: boolean): 'loading' | 'ready' {
  return hasData || !fromCache ? 'ready' : 'loading';
}

export type GeminiLoadStatus = 'loading' | 'ready' | 'failed';

/** Whether the usage documents of a snapshot include the current month. */
export function geminiHasMonth(ids: readonly string[], month: string): boolean {
  return ids.includes(month);
}

/**
 * The next state of a read after a snapshot. A page that is ready stays ready (a dropped connection must not bring
 * the spinner back); one that failed stays failed until the server answers; only a retry starts at loading again.
 */
export function geminiSettleLoad(current: GeminiLoadStatus, hasData: boolean, fromCache: boolean): GeminiLoadStatus {
  if (geminiLoadState(hasData, fromCache) === 'ready') return 'ready';
  return current;
}
