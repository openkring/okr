import { describe, expect, it } from 'vitest';

import { DiaryModel } from '@okr/shared-models';

import { buildDiaryRangeTree, diaryNeighbourQuery, diaryNeighbourScope, diaryRangeBounds, diaryRangeOfYear, diaryRangeTree, isWideDiaryRange } from './diary-range.util';

describe('buildDiaryRangeTree', () => {
  it('builds newest-first centuries → decades → years, clipped to the range', () => {
    const tree = buildDiaryRangeTree(1930, 2026);
    expect(tree.map(n => n.range.label)).toEqual(['20xx', '19xx']);
    expect(tree[0].children.map(n => n.range.label)).toEqual(['202x', '201x', '200x']);
    expect(tree[0].children[0].children.map(n => n.range.label)).toEqual(['2026', '2025', '2024', '2023', '2022', '2021', '2020']);
    expect(tree[1].children[tree[1].children.length - 1].range).toEqual({ level: 'decade', from: 1930, to: 1939, label: '193x' });
  });

  it('clips a century to the first and current year', () => {
    expect(buildDiaryRangeTree(1930, 2026)[0].range).toMatchObject({ from: 2000, to: 2026 });
    expect(buildDiaryRangeTree(1930, 2026)[1].range).toMatchObject({ from: 1930, to: 1999 });
  });

  it('includes an 18xx century when firstYear is in it', () => {
    expect(buildDiaryRangeTree(1895, 1905).map(n => n.range.label)).toEqual(['19xx', '18xx']);
  });
});

describe('diaryRangeTree', () => {
  it('offers next year, so an entry written ahead can be reached', () => {
    const years = diaryRangeTree(new Date(2026, 11, 29))[0].children[0].children.map(n => n.range.label);
    expect(years.slice(0, 2)).toEqual(['2027', '2026']);
  });

  it('opens the next decade in its last year', () => {
    expect(diaryRangeTree(new Date(2029, 11, 29))[0].children[0].range).toMatchObject({ label: '203x', from: 2030, to: 2030 });
  });
});

describe('diaryRangeBounds', () => {
  it('gives store-date bounds', () => {
    expect(diaryRangeBounds(diaryRangeOfYear(1984))).toEqual({ from: '19840000', to: '19841231' });
  });
});

describe('isWideDiaryRange', () => {
  it('treats all and centuries as wide, decades and years not', () => {
    const tree = buildDiaryRangeTree(1930, 2026);
    expect(isWideDiaryRange(undefined)).toBe(true);
    expect(isWideDiaryRange(tree[1].range)).toBe(true);
    expect(isWideDiaryRange(tree[1].children[0].range)).toBe(false);
    expect(isWideDiaryRange(diaryRangeOfYear(2026))).toBe(false);
  });
});

describe('diaryNeighbourQuery', () => {
  const day = { date: '20261011', scope: 'day' } as DiaryModel;
  it('keeps the read rule and a strict date bound', () => {
    expect(diaryNeighbourQuery('u1', 'bka', day, 'prev')).toEqual([
      { key: 'authorKey', operator: '==', value: 'u1' },
      { key: 'tenants', operator: 'array-contains', value: 'bka' },
      { key: 'date', operator: '<', value: '20261011' },
    ]);
  });
  it('pins the scope for an aggregate, so the next year is one hit away instead of 370', () => {
    expect(diaryNeighbourQuery('u1', 'bka', { date: '19840000', scope: 'year' } as DiaryModel, 'next'))
      .toContainEqual({ key: 'scope', operator: '==', value: 'year' });
  });
  it('treats a legacy entry without scope as a day', () => {
    expect(diaryNeighbourScope({ date: '20261011' } as DiaryModel)).toBe('day');
  });
});
