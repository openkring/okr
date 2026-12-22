import { describe, expect, it } from 'vitest';

import {
  addDiaryBacklogResults, diaryBacklogParams, diaryBacklogSkippedCount, EMPTY_DIARY_BACKLOG_RESULT, parseDiaryExportYear,
} from './diary-archive-export.util';

describe('parseDiaryExportYear', () => {
  it('accepts a whole year up to the current one', () => {
    expect(parseDiaryExportYear('2024', 2026)).toBe(2024);
    expect(parseDiaryExportYear(' 2026 ', 2026)).toBe(2026);
  });

  it('refuses the future, the time before the diary and anything that is not a year', () => {
    expect(parseDiaryExportYear('2027', 2026)).toBeUndefined();
    expect(parseDiaryExportYear('1900', 2026)).toBeUndefined();
    expect(parseDiaryExportYear('24', 2026)).toBeUndefined();
    expect(parseDiaryExportYear('2024.5', 2026)).toBeUndefined();
    expect(parseDiaryExportYear('', 2026)).toBeUndefined();
    expect(parseDiaryExportYear(undefined, 2026)).toBeUndefined();
  });
});

describe('addDiaryBacklogResults', () => {
  it('sums the counts and the skip reasons, keeping the latest nextDate', () => {
    const first = addDiaryBacklogResults(EMPTY_DIARY_BACKLOG_RESULT,
      { written: 3, created: 1, unchanged: 2, skipped: { ambiguous: 1 }, nextDate: '20240310' });
    expect(first.nextDate).toBe('20240310');
    const total = addDiaryBacklogResults(first, { written: 2, created: 0, unchanged: 5, skipped: { ambiguous: 2, empty: 1 } });
    expect(total).toEqual({ written: 5, created: 1, unchanged: 7, skipped: { ambiguous: 3, empty: 1 } });
  });

  it('does not change the empty start value', () => {
    addDiaryBacklogResults(EMPTY_DIARY_BACKLOG_RESULT, { written: 1, created: 1, unchanged: 0, skipped: { x: 1 } });
    expect(EMPTY_DIARY_BACKLOG_RESULT).toEqual({ written: 0, created: 0, unchanged: 0, skipped: {} });
  });
});

describe('diaryBacklogSkippedCount / diaryBacklogParams', () => {
  it('counts every skip reason and fills the summary placeholders', () => {
    const result = { written: 4, created: 2, unchanged: 9, skipped: { ambiguous: 1, empty: 2 } };
    expect(diaryBacklogSkippedCount(result)).toBe(3);
    expect(diaryBacklogParams(2024, result)).toEqual({ year: '2024', written: '4', created: '2', unchanged: '9', skipped: '3' });
  });
});
