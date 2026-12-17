import { DateFormat, addDuration, convertDateFormatToString, subDuration } from '@okr/shared-util-core';

/** 1 `currency` = `rate` CHF; `date` is the StoreDate of the month's last day. */
export interface SnbRate {
  currency: string;
  date: string;
  rate: number;
}

/** The SNB publishes this many months back; the job keeps the last 24, counted from the current UTC month. */
const MONTHS_KEPT = 24;

/** yyyy-mm → StoreDate of the first day, through the shared converter. */
function firstOfMonth(month: string): string {
  return convertDateFormatToString(`${month}-01`, DateFormat.IsoDate, DateFormat.StoreDate);
}

function monthOf(storeDate: string): string {
  return `${storeDate.slice(0, 4)}-${storeDate.slice(4, 6)}`;
}

/** The oldest month (yyyy-mm) to keep: 24 months including the current one. */
export function snbFromMonth(nowMs: number): string {
  return monthOf(subDuration(firstOfMonth(new Date(nowMs).toISOString().slice(0, 7)), { months: MONTHS_KEPT - 1 }));
}

function lastDayOfMonth(month: string): string {
  return subDuration(addDuration(firstOfMonth(month), { months: 1 }), { days: 1 });
}

function fields(line: string): string[] {
  return line.split(';').map((field) => field.trim().replace(/^"|"$/g, ''));
}

/**
 * The SNB cube `devkum` as CSV: `"Date";"D0";"D1";"Value"`, D0 `M1` = month-end (`M0` = monthly average), D1 the
 * currency with its quantity (`JPY100` = 100 yen). Series like `USD3M` are no currencies. Anything that is not this
 * table (an HTML error page) gives no rates.
 */
export function parseSnbCsv(csv: string, fromMonth: string): SnbRate[] {
  const rates: SnbRate[] = [];
  for (const line of csv.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const [month, kind, series, value] = fields(line);
    if (!month || !/^\d{4}-\d{2}$/.test(month) || kind !== 'M1' || month < fromMonth) continue;
    const match = /^([A-Z]{3})(\d+)$/.exec(series ?? '');
    if (!match) continue;
    const perUnit = Number(value) / Number(match[2]);
    if (!value || !Number.isFinite(perUnit) || perUnit <= 0) continue;
    rates.push({ currency: match[1], date: lastDayOfMonth(month), rate: perUnit });
  }
  return rates;
}
