import { describe, expect, it } from 'vitest';
import { staggerLevels, timelineAxisLength, timelinePositions, yearTicks } from './timeline-layout.util';

const DATES = ['20190604', '20200815', '20211101', '20230301', '20250217'];

describe('timelinePositions', () => {
  it('proportional: starts at 0, is monotonic and keeps minGap', () => {
    const p = timelinePositions(DATES, 'proportional', 1000, 120);
    expect(p[0]).toBe(0);
    for (let i = 1; i < p.length; i++) expect(p[i] - p[i - 1]).toBeGreaterThanOrEqual(120);
  });

  it('proportional: identical dates advance by minGap, no NaN', () => {
    expect(timelinePositions(['20240101', '20240101', '20240101'], 'proportional', 1000, 120)).toEqual([0, 120, 240]);
  });

  it('proportional: an invalid date sits at previous + minGap', () => {
    const p = timelinePositions(['20240101', '20241231', 'xx'], 'proportional', 1000, 120);
    expect(p).toEqual([0, 1000, 1120]);
  });

  it('single item and empty list', () => {
    expect(timelinePositions(['20240101'], 'proportional', 1000, 120)).toEqual([0]);
    expect(timelinePositions(['20240101'], 'even', 1000, 120)).toEqual([0]);
    expect(timelinePositions([], 'even', 1000, 120)).toEqual([]);
  });

  it('even spreads over length', () => {
    expect(timelinePositions(['20240101', '20240102', '20240103'], 'even', 1000, 120)).toEqual([0, 500, 1000]);
  });

  it('even honours minGap and may exceed length', () => {
    expect(timelinePositions(['20240101', '20240102', '20240103'], 'even', 100, 120)).toEqual([0, 120, 240]);
  });
});

describe('timelineAxisLength', () => {
  it('is the last position, 0 for <= 1 item', () => {
    expect(timelineAxisLength([])).toBe(0);
    expect(timelineAxisLength([0])).toBe(0);
    expect(timelineAxisLength([0, 120, 300])).toBe(300);
  });
});

describe('staggerLevels', () => {
  it('alternates 0/1 when there is room', () => {
    expect(staggerLevels([0, 100, 200], 150, 2)).toEqual([0, 1, 0]);
  });

  it('uses level 2 where the same level would still overlap', () => {
    expect(staggerLevels([0, 50, 100], 150, 3)).toEqual([0, 1, 2]);
  });

  it('never uses level 2 with maxLevels 2', () => {
    expect(staggerLevels([0, 50, 100], 150, 2)).toEqual([0, 1, 0]);
  });
});

describe('yearTicks', () => {
  it('one tick per 1 January between first and last date, increasing', () => {
    const p = timelinePositions(DATES, 'proportional', 1000, 120);
    const ticks = yearTicks(DATES, p);
    expect(ticks.map((t) => t.year)).toEqual([2020, 2021, 2022, 2023, 2024, 2025]);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i].offset).toBeGreaterThan(ticks[i - 1].offset);
    expect(ticks[0].offset).toBeGreaterThan(p[0]);
    expect(ticks[0].offset).toBeLessThan(p[1]);
  });

  it('no ticks for fewer than two dates', () => {
    expect(yearTicks(['20240101'], [0])).toEqual([]);
  });
});
