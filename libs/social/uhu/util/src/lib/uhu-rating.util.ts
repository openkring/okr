import { DateFormat, convertDateFormatToString, getDayDiff } from '@okr/shared-util-core';
import { UHU_LIMITS } from './uhu-request-state.util';

/** A StoreDateTime (yyyyMMddHHmmss) or StoreDate as StoreDate. */
export function uhuStoreDate(value: string): string {
  return value.length === 14 ? convertDateFormatToString(value, DateFormat.StoreDateTime, DateFormat.StoreDate) : value;
}

/** `yyyy-mm` of a timestamp; a rating carries no day and no time. */
export function ratingMonth(storeDateTime: string): string {
  const digits = storeDateTime.replace(/\D/g, '');
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}`;
}

/** Helper keys (or library entry keys) whose queue holds at least 2 ratings or one that waited 14 days. */
export function selectRatingsToPublish(queue: { helperKey: string; entryKey?: string; queuedAt: string }[], today: string): string[] {
  const byHelper = new Map<string, { count: number; oldest: number }>();
  for (const item of queue) {
    const age = getDayDiff(uhuStoreDate(item.queuedAt), today);
    const key = item.entryKey || item.helperKey;
    const entry = byHelper.get(key) ?? { count: 0, oldest: 0 };
    byHelper.set(key, { count: entry.count + 1, oldest: Math.max(entry.oldest, age) });
  }
  return [...byHelper.entries()]
    .filter(([, e]) => e.count >= UHU_LIMITS.ratingBatchMin || e.oldest >= UHU_LIMITS.ratingMaxWaitDays)
    .map(([key]) => key);
}
