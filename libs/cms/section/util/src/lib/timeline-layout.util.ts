import { TimelineSpacing } from '@okr/shared-models';
import { classifyStoreDate, getDayDiff } from '@okr/shared-util-core';

/** True for a complete, plausible StoreDate (yyyyMMdd). */
function isFull(date: string): boolean {
  return classifyStoreDate(date) === 'full';
}

/**
 * Pixel offsets of the items along the axis (spec §6.6).
 * `even`: `i * max(minGap, length / (n - 1))`. `proportional`: by elapsed days from the first valid date,
 * then a forward pass pushes every item to at least `previous + minGap`, so the axis may exceed `length`.
 * An invalid date is placed at `previous + minGap`; equal dates never divide by zero.
 */
export function timelinePositions(
  dates: readonly string[],
  spacing: TimelineSpacing,
  length: number,
  minGap: number,
): number[] {
  const n = dates.length;
  if (n === 0) return [];
  if (n === 1) return [0];
  if (spacing === 'even') {
    const step = Math.max(minGap, length / (n - 1));
    return dates.map((_, i) => i * step);
  }

  const valid = dates.filter(isFull);
  const first = valid[0];
  const days = dates.map((d) => (first !== undefined && isFull(d) ? getDayDiff(first, d) : -1));
  const span = Math.max(0, ...days);

  const positions: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      positions.push(0);
      continue;
    }
    const floor = positions[i - 1] + minGap;
    const raw = days[i] >= 0 && span > 0 ? (days[i] / span) * length : 0;
    positions.push(days[i] >= 0 ? Math.max(raw, floor) : floor);
  }
  return positions;
}

/** Total axis length in pixels: the last position, 0 for one item or none. */
export function timelineAxisLength(positions: readonly number[]): number {
  return positions.length <= 1 ? 0 : positions[positions.length - 1];
}

/**
 * Vertical stagger level per item. Levels 0 and 1 alternate; level 2 (only when `maxLevels` is 3) is used where
 * the preferred level's previous label would still overlap.
 */
export function staggerLevels(positions: readonly number[], labelWidth: number, maxLevels: 2 | 3): number[] {
  const lastOnLevel: number[] = [];
  return positions.map((pos, i) => {
    let level = i % 2;
    const overlaps = (l: number) => lastOnLevel[l] !== undefined && pos - lastOnLevel[l] < labelWidth;
    if (i >= 2 && maxLevels === 3 && overlaps(level)) level = 2;
    lastOnLevel[level] = pos;
    return level;
  });
}

/**
 * One tick per 1 January strictly after the first date up to the last date. The offset is interpolated between
 * the positions of the two neighbouring items. Invalid dates are ignored.
 */
export function yearTicks(
  dates: readonly string[],
  positions: readonly number[],
): { year: number; offset: number }[] {
  const idx = dates.map((_, i) => i).filter((i) => isFull(dates[i]));
  if (idx.length < 2) return [];
  const firstDate = dates[idx[0]];
  const lastDate = dates[idx[idx.length - 1]];
  const ticks: { year: number; offset: number }[] = [];
  for (let year = Number(firstDate.substring(0, 4)) + 1; year <= Number(lastDate.substring(0, 4)); year++) {
    const jan1 = `${year}0101`;
    if (jan1 <= firstDate || jan1 > lastDate) continue;
    let k = 0;
    while (k < idx.length - 2 && dates[idx[k + 1]] <= jan1) k++;
    const a = idx[k];
    const b = idx[k + 1];
    const total = getDayDiff(dates[a], dates[b]);
    const part = getDayDiff(dates[a], jan1);
    const t = total > 0 ? Math.min(1, Math.max(0, part / total)) : 0;
    ticks.push({ year, offset: positions[a] + t * (positions[b] - positions[a]) });
  }
  return ticks;
}
