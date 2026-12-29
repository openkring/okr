import { DbQuery, DiaryModel, DiaryScope } from '@okr/shared-models';

import { DIARY_FIRST_YEAR } from './diary-date.util';

/**
 * The diary's period selector mirrors the Drive archive's folder tree (spec 1.106 §1.2):
 * Jahrhundert (`19xx`) → Jahrzehnt (`198x`) → Jahr (`1984`). Any node can be selected; its
 * range is clipped to the years that can hold entries at all.
 */
export type DiaryRangeLevel = 'century' | 'decade' | 'year';

export interface DiaryRange {
  level: DiaryRangeLevel;
  /** first year, inclusive */
  from: number;
  /** last year, inclusive */
  to: number;
  /** '19xx' | '198x' | '1984' */
  label: string;
}

export interface DiaryRangeNode {
  range: DiaryRange;
  children: DiaryRangeNode[];
}

export function diaryRangeOfYear(year: number): DiaryRange {
  return { level: 'year', from: year, to: year, label: String(year) };
}

/**
 * Newest first at every level. A century or decade only appears when it holds at least one year
 * between `firstYear` and `lastYear`, and its `from`/`to` are clipped to that window.
 */
export function buildDiaryRangeTree(firstYear: number, lastYear: number): DiaryRangeNode[] {
  const centuries: DiaryRangeNode[] = [];
  for (let c = Math.floor(lastYear / 100); c >= Math.floor(firstYear / 100); c--) {
    const decades: DiaryRangeNode[] = [];
    for (let d = Math.min(c * 10 + 9, Math.floor(lastYear / 10)); d >= Math.max(c * 10, Math.floor(firstYear / 10)); d--) {
      const years: DiaryRangeNode[] = [];
      for (let y = Math.min(d * 10 + 9, lastYear); y >= Math.max(d * 10, firstYear); y--) {
        years.push({ range: diaryRangeOfYear(y), children: [] });
      }
      decades.push({ range: { level: 'decade', from: years[years.length - 1].range.from, to: years[0].range.to, label: `${d}x` }, children: years });
    }
    centuries.push({ range: { level: 'century', from: decades[decades.length - 1].range.from, to: decades[0].range.to, label: `${c}xx` }, children: decades });
  }
  return centuries;
}

/**
 * The tree the period selector offers. It ends with next year: an entry may be written ahead, and an
 * app left open over New Year still reaches the new year's entries.
 */
export function diaryRangeTree(today = new Date()): DiaryRangeNode[] {
  return buildDiaryRangeTree(DIARY_FIRST_YEAR, today.getFullYear() + 1);
}

/** `DateFormat.StoreDate` bounds; the zero-day start includes the year's aggregates. */
export function diaryRangeBounds(range: DiaryRange): { from: string; to: string } {
  return { from: `${range.from}0000`, to: `${range.to}1231` };
}

/** All years (undefined) and whole centuries load enough entries to warrant the hint. */
export function isWideDiaryRange(range: DiaryRange | undefined): boolean {
  return range === undefined || range.level === 'century';
}
/** Legacy documents may lack `scope` (Firestore reads skip model defaults) — they are days. */
export function diaryNeighbourScope(diary: DiaryModel): DiaryScope {
  return diary.scope ?? 'day';
}

/**
 * The query for the nearest older (`prev`) or newer (`next`) entry of the same scope (spec 1.106
 * §2.1). The two equality constraints are the read rule and must stay. Days filter scope in
 * memory (a legacy day without `scope` would fail `scope == 'day'`), and the next day is at most a
 * few aggregates away. Aggregates pin `scope ==`: without it, the next year aggregate lies behind
 * ~370 day entries. That costs the indexes `authorKey`, `tenants`, `scope`, `date` ASC and DESC.
 */
export function diaryNeighbourQuery(authorKey: string, tenantId: string, current: DiaryModel, direction: 'prev' | 'next'): DbQuery[] {
  const query: DbQuery[] = [
    { key: 'authorKey', operator: '==', value: authorKey },
    { key: 'tenants', operator: 'array-contains', value: tenantId },
  ];
  const scope = diaryNeighbourScope(current);
  if (scope !== 'day') query.push({ key: 'scope', operator: '==', value: scope });
  query.push({ key: 'date', operator: direction === 'prev' ? '<' : '>', value: current.date });
  return query;
}
