import { TripModel } from '@okr/shared-models';

/** A startDate range, both ends StoreDates ('yyyyMMdd') and inclusive. */
export type TripRange = { from: string; to: string };

/** How many months the Logbuch loads when it opens: the newest month and the one before it. */
const HEAD_MONTHS = 2;

/** The year filter holds 99 for «all years» (see yearMatches). */
function isAllYears(year: number): boolean {
  return year < 1000;
}

/** First month (1-12) of the range the Logbuch opens with. */
function headStartMonth(year: number, today: Date): number {
  const newestMonth = year === today.getFullYear() ? today.getMonth() + 1 : 12;
  return Math.max(1, newestMonth - HEAD_MONTHS + 1);
}

function storeDate(year: number, month: number, day: string): string {
  return `${year}${String(month).padStart(2, '0')}${day}`;
}

/** The StoreDate range of a whole year. */
export function tripYearRange(year: number): TripRange {
  return { from: storeDate(year, 1, '01'), to: storeDate(year, 12, '31') };
}

/**
 * The startDate ranges the Logbuch loads, newest first; one listener each.
 *
 * The first range holds the two newest months and stays open until the end of the year, so a kiosk
 * that is never reloaded still receives the trips of the next month. `earlierMonths` adds one range
 * per older month, never beyond January of the selected year.
 * Returns undefined for «all years»: there is no bound, the whole collection is loaded.
 */
export function getTripRanges(year: number, earlierMonths: number, today = new Date()): TripRange[] | undefined {
  if (isAllYears(year)) return undefined;
  const start = headStartMonth(year, today);
  const ranges: TripRange[] = [{ from: storeDate(year, start, '01'), to: storeDate(year, 12, '31') }];
  for (let month = start - 1; month >= Math.max(1, start - earlierMonths); month--) {
    // the 31st works as an inclusive upper bound for every month: StoreDates compare as strings
    ranges.push({ from: storeDate(year, month, '01'), to: storeDate(year, month, '31') });
  }
  return ranges;
}

/** Whether the selected year still has months before the loaded ones. */
export function hasEarlierTripMonths(year: number, earlierMonths: number, today = new Date()): boolean {
  return !isAllYears(year) && headStartMonth(year, today) - earlierMonths > 1;
}

/** Joins several trip lists without duplicates; the copy from the earlier list wins. */
export function mergeTrips(lists: TripModel[][]): TripModel[] {
  const byKey = new Map<string, TripModel>();
  for (const trip of lists.flat()) {
    if (!byKey.has(trip.okey)) byKey.set(trip.okey, trip);
  }
  return [...byKey.values()];
}
