/**
 * The journal's own internet use per day (spec 1.232 §5.3, revised 2026-12-25): information only, per device, kept in
 * the journal database (meta `usage`). Days are device-local `yyyyMMdd` strings.
 */

export interface UsageBytes {
  records: number;
  photos: number;
}

export interface DayUsage {
  day: string;
  up: UsageBytes;
  down: UsageBytes;
  /** Minutes with a connection, in ms: app in front, network up, last round not offline. */
  onlineMs: number;
}

export type UsageLog = Record<string, DayUsage>;

export interface UsageDelta {
  upRecords?: number;
  upPhotos?: number;
  downRecords?: number;
  downPhotos?: number;
  onlineMs?: number;
}

/** The device-local day of a time as `yyyyMMdd`. */
export function usageDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/** Days older than this (before today) are dropped. */
export const USAGE_KEEP_DAYS = 120;

const DAY = /^\d{8}$/;

const emptyDay = (day: string): DayUsage => ({ day, up: { records: 0, photos: 0 }, down: { records: 0, photos: 0 }, onlineMs: 0 });

/** A non-negative finite number, else 0. */
const amount = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

/** The stored log; anything malformed is dropped (never throws). */
export function parseUsage(raw: string | undefined): UsageLog {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const log: UsageLog = {};
  for (const [day, value] of Object.entries(data as Record<string, unknown>)) {
    if (!DAY.test(day) || !value || typeof value !== 'object') continue;
    const v = value as { up?: Partial<UsageBytes>; down?: Partial<UsageBytes>; onlineMs?: unknown };
    log[day] = {
      day,
      up: { records: amount(v.up?.records), photos: amount(v.up?.photos) },
      down: { records: amount(v.down?.records), photos: amount(v.down?.photos) },
      onlineMs: amount(v.onlineMs),
    };
  }
  return log;
}

/** Adds a delta to a day (a new log; negative or non-finite parts are ignored). */
export function addUsage(log: UsageLog, day: string, delta: UsageDelta): UsageLog {
  if (!DAY.test(day)) return log;
  const d = log[day] ?? emptyDay(day);
  return {
    ...log,
    [day]: {
      day,
      up: { records: d.up.records + amount(delta.upRecords), photos: d.up.photos + amount(delta.upPhotos) },
      down: { records: d.down.records + amount(delta.downRecords), photos: d.down.photos + amount(delta.downPhotos) },
      onlineMs: d.onlineMs + amount(delta.onlineMs),
    },
  };
}

const dayMs = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)));

/** Drops the days more than `keepDays` before today. */
export function pruneUsage(log: UsageLog, today: string, keepDays = USAGE_KEEP_DAYS): UsageLog {
  if (!DAY.test(today)) return log;
  const oldest = dayMs(today) - keepDays * 86_400_000;
  return Object.fromEntries(Object.entries(log).filter(([day]) => dayMs(day) >= oldest));
}

/** True when the day used anything at all. */
export function hasUsage(d: DayUsage | undefined): boolean {
  return !!d && (d.onlineMs > 0 || d.up.records + d.up.photos + d.down.records + d.down.photos > 0);
}

/** The days before today with any use, newest first, at most `count`. */
export function usageDays(log: UsageLog, today: string, count = 14): DayUsage[] {
  return Object.values(log)
    .filter((d) => d.day < today && hasUsage(d))
    .sort((a, b) => b.day.localeCompare(a.day))
    .slice(0, count);
}

/** The sum of all kept days; `day` is the first day with any use ('' when there is none). */
export function usageTotal(log: UsageLog): DayUsage {
  const used = Object.values(log).filter(hasUsage).sort((a, b) => a.day.localeCompare(b.day));
  const total = emptyDay(used[0]?.day ?? '');
  for (const d of used) {
    total.up.records += d.up.records;
    total.up.photos += d.up.photos;
    total.down.records += d.down.records;
    total.down.photos += d.down.photos;
    total.onlineMs += d.onlineMs;
  }
  return total;
}

/** The JSON size of a value in bytes (UTF-8), the estimate for a change record on the wire. */
export function jsonBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value) ?? '').length;
  } catch {
    return 0;
  }
}
