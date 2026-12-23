import { addDays, addMonths } from 'date-fns';
import { CalEventModel, DbQuery } from '@okr/shared-models';
import { DateFormat, die, fill, formatPattern, getCaleventLastDay, parseDate } from '@okr/shared-util-core';

/**
 * A date range of calevents on screen (1.197). Both ends are StoreDates (yyyymmdd) and inclusive.
 * The list and the calendar load the months of their range instead of the whole collection.
 */
export type CaleventRange = { from: string; to: string };

/** The list starts this many days before today. */
export const LIST_RANGE_DAYS_BACK = 7;
/** «Frühere/Spätere Termine laden» extends the list range by this many months. */
export const LIST_STEP_MONTHS = 1;
/** «Weiter suchen» extends the list range by this many months while a search term is set. */
export const SEARCH_STEP_MONTHS = 6;
/** A range never spans more than this many months; extending trims the opposite end. */
export const MAX_RANGE_MONTHS = 24;

function toStoreDate(date: Date): string {
  return formatPattern(date, DateFormat.StoreDate);
}

function fromStoreDate(storeDate: string): Date {
  return parseDate(storeDate, DateFormat.StoreDate) ?? die('calevent-range.util: invalid date ' + storeDate);
}

function monthKey(date: Date): string {
  return formatPattern(date, 'yyyyMM');
}

function firstOfMonth(month: string): Date {
  return new Date(+month.slice(0, 4), +month.slice(4, 6) - 1, 1);
}

/** Today − 7 days … today + 1 month (day clamped, 31 Jan + 1 month = 28/29 Feb). */
export function defaultListRange(today = new Date()): CaleventRange {
  return {
    from: toStoreDate(addDays(today, -LIST_RANGE_DAYS_BACK)),
    to: toStoreDate(addMonths(today, LIST_STEP_MONTHS)),
  };
}

/**
 * Moves one end of the range by `months`. If the result spans more than MAX_RANGE_MONTHS,
 * the opposite end is trimmed to keep exactly that span.
 */
export function extendRange(range: CaleventRange, direction: 'earlier' | 'later', months: number): CaleventRange {
  if (direction === 'later') {
    const to = addMonths(fromStoreDate(range.to), months);
    const minFrom = addDays(addMonths(to, -MAX_RANGE_MONTHS), 1);
    const from = fromStoreDate(range.from) < minFrom ? toStoreDate(minFrom) : range.from;
    return { from, to: toStoreDate(to) };
  }
  const from = addMonths(fromStoreDate(range.from), -months);
  const maxTo = addDays(addMonths(from, MAX_RANGE_MONTHS), -1);
  const to = fromStoreDate(range.to) > maxTo ? toStoreDate(maxTo) : range.to;
  return { from: toStoreDate(from), to };
}

/** The whole month `month` (yyyymm), used by «Gehe zu Datum». */
export function rangeStartingAt(month: string): CaleventRange {
  const first = firstOfMonth(month);
  return { from: toStoreDate(first), to: toStoreDate(addDays(addMonths(first, 1), -1)) };
}

/**
 * Maps the legacy year route parameter to a range: another real year opens its January,
 * anything else (the current year, 98 = «Demnächst», 99 = all years, NaN) opens the default range.
 */
export function rangeForYearParam(year: number, today = new Date()): CaleventRange {
  const legacyYear = legacyYearToOpen(year, today.getFullYear());
  return legacyYear === undefined ? defaultListRange(today) : rangeStartingAt(`${legacyYear}01`);
}

/**
 * The year a legacy year link asks to open, or undefined when it asks for nothing special
 * (no year, the current year, the old sentinels 98/99). Test the PARAMETER, never the range it
 * maps to: the default range starts a week back, i.e. in the previous year during 1–7 January.
 */
export function legacyYearToOpen(year: number, currentYear: number): number | undefined {
  return Number.isInteger(year) && year >= 1000 && year <= 9999 && year !== currentYear ? year : undefined;
}

/** FullCalendar's `datesSet` range (end exclusive) as an inclusive StoreDate range. */
export function rangeFromCalendarView(start: Date, endExclusive: Date): CaleventRange {
  return { from: toStoreDate(start), to: toStoreDate(addDays(endExclusive, -1)) };
}

/** Sorted yyyymm keys from the month before `from` (multi-day events) through the month of `to`. */
export function monthsToLoad(range: CaleventRange): string[] {
  const months: string[] = [];
  const last = range.to.slice(0, 6);
  let current = addMonths(firstOfMonth(range.from.slice(0, 6)), -1);
  while (monthKey(current) <= last) {
    months.push(monthKey(current));
    current = addMonths(current, 1);
  }
  return months;
}

/** The startDate bounds of one month (yyyymm) as a Firestore query. */
export function monthQuery(month: string): DbQuery[] {
  return [
    { key: 'startDate', operator: '>=', value: `${month}01` },
    { key: 'startDate', operator: '<', value: `${monthKey(addMonths(firstOfMonth(month), 1))}01` },
  ];
}

/** True if the event touches the range (multi-day events count by their last day). */
export function overlapsRange(event: Pick<CalEventModel, 'startDate' | 'endDate'>, range: CaleventRange): boolean {
  return event.startDate <= range.to && getCaleventLastDay(event) >= range.from;
}

export function isDateInRange(date: string, range: CaleventRange): boolean {
  return date >= range.from && date <= range.to;
}

/**
 * Merges the snapshots of several month listeners. An event moved between months can sit in two
 * snapshots for a moment: the copy from the later snapshot wins. Sorted by start date and time.
 */
export function mergeMonthSnapshots(snapshots: CalEventModel[][]): CalEventModel[] {
  const byKey = new Map<string, CalEventModel>();
  for (const snapshot of snapshots) {
    for (const event of snapshot) {
      byKey.delete(event.okey);
      byKey.set(event.okey, event);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    `${a.startDate}${a.startTime ?? ''}`.localeCompare(`${b.startDate}${b.startTime ?? ''}`));
}

/**
 * The toast after saving an event outside the list range. Ionic renders toast messages as HTML
 * (innerHTMLTemplatesEnabled) and the name comes from Firestore, so it is escaped here.
 */
export function savedOutsideRangeMessage(template: string, name: string, date: string): string {
  const escaped = (name ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return fill(template, { name: escaped, date });
}

/**
 * Query bounds of a calendar section (1.197). The timeline (past shown, no maximum) is a
 * chronology of the whole calendar and stays unbounded. Otherwise the query starts a year back
 * (past shown) or a month back, and ends today only when upcoming events are hidden.
 */
export function sectionQueryBounds(showPast: boolean, showUpcoming: boolean, maxEvents: number | undefined, today: string): { from?: string; to?: string } {
  if (showPast && maxEvents === undefined) return {};
  const from = toStoreDate(addMonths(fromStoreDate(today), showPast ? -12 : -1));
  return showUpcoming ? { from } : { from, to: today };
}

/** The proposed occurrences of a schedule poll: dates first, text columns last ('9' sorts after any yyyyMMdd). */
export function pollProposals(series: CalEventModel[]): CalEventModel[] {
  const sortKey = (e: CalEventModel) => e.columnLabel ? '9' + e.columnLabel : e.startDate + e.startTime;
  return series.filter(e => e.state === 'proposed').sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
}

/** A live poll is missing once its series has loaded without a single proposal; undefined = still loading. */
export function isPollMissing(series: CalEventModel[] | undefined): boolean {
  return series !== undefined && pollProposals(series).length === 0;
}
