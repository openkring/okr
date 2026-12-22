import { DIARY_FIRST_YEAR } from './diary-date.util';

/** The `exportDiaryBacklog` request (spec 1.34 «Drive-Export»): one year, optionally resumed at `fromDate`. */
export interface DiaryBacklogRequest {
  year: number;
  dryRun: boolean;
  /** StoreDate inside `year` to resume a run that stopped at its time limit (its `nextDate`). */
  fromDate?: string;
}

/** The callable's answer. `nextDate` is set when the run stopped at its time limit. */
export interface DiaryBacklogResult {
  written: number;
  created: number;
  unchanged: number;
  skipped: Record<string, number>;
  nextDate?: string;
}

export const EMPTY_DIARY_BACKLOG_RESULT: DiaryBacklogResult = { written: 0, created: 0, unchanged: 0, skipped: {} };

/**
 * The year typed into the export prompt, or undefined when it is no whole year between the diary's first
 * year and `currentYear` (the same bounds the callable enforces).
 */
export function parseDiaryExportYear(value: string | undefined, currentYear: number): number | undefined {
  const text = (value ?? '').trim();
  if (!/^\d{4}$/.test(text)) return undefined;
  const year = Number(text);
  return year >= DIARY_FIRST_YEAR && year <= currentYear ? year : undefined;
}

/** Adds the counts of one call to the running total of a year; `nextDate` is the latest call's. */
export function addDiaryBacklogResults(total: DiaryBacklogResult, part: DiaryBacklogResult): DiaryBacklogResult {
  const skipped = { ...total.skipped };
  for (const [reason, count] of Object.entries(part.skipped ?? {})) skipped[reason] = (skipped[reason] ?? 0) + count;
  const sum: DiaryBacklogResult = {
    written: total.written + (part.written ?? 0),
    created: total.created + (part.created ?? 0),
    unchanged: total.unchanged + (part.unchanged ?? 0),
    skipped,
  };
  if (part.nextDate) sum.nextDate = part.nextDate;
  return sum;
}

/** All skipped entries of a result, whatever the reason. */
export function diaryBacklogSkippedCount(result: DiaryBacklogResult): number {
  return Object.values(result.skipped ?? {}).reduce((sum, count) => sum + count, 0);
}

/** The `{placeholders}` of the summary texts (single braces: `translateAll` strips Transloco's double ones). */
export function diaryBacklogParams(year: number, result: DiaryBacklogResult): Record<string, string> {
  return {
    year: String(year),
    written: String(result.written),
    created: String(result.created),
    unchanged: String(result.unchanged),
    skipped: String(diaryBacklogSkippedCount(result)),
  };
}
