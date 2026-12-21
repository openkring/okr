import { MAX_WORLD_CLOCKS, MeasurementEntry, WorldClockEntry } from './clock.model';
import { formatStopwatch } from './clock-format';
import { lapTimes } from './stopwatch.util';

/** Adds a location to the Weltuhr (end of the list); a location already there or a full list leaves it unchanged. */
export function addWorldClock(list: WorldClockEntry[], entry: WorldClockEntry, max = MAX_WORLD_CLOCKS): WorldClockEntry[] {
  if (list.some((e) => e.locationKey === entry.locationKey) || list.length >= max) return list;
  return [...list, entry];
}

export function removeWorldClock(list: WorldClockEntry[], locationKey: string): WorldClockEntry[] {
  return list.filter((e) => e.locationKey !== locationKey);
}

/** Moves a row one place up (−1) or down (+1); out of range leaves it. */
export function moveWorldClock(list: WorldClockEntry[], locationKey: string, step: -1 | 1): WorldClockEntry[] {
  const from = list.findIndex((e) => e.locationKey === locationKey);
  const to = from + step;
  if (from < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Applies an `ion-reorder` move. */
export function reorderWorldClocks(list: WorldClockEntry[], from: number, to: number): WorldClockEntry[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export interface MeasurementCsvLabels {
  date: string;
  name: string;
  total: string;
  lap: string;
}

/** The Messprotokoll as CSV rows: one row per measurement, one column per lap (as many as the longest entry). */
export function measurementRows(log: MeasurementEntry[], labels: MeasurementCsvLabels, formatDate: (epochMs: number) => string): string[][] {
  const maxLaps = log.reduce((m, e) => Math.max(m, e.splits.length), 0);
  const header = [labels.date, labels.name, labels.total, ...Array.from({ length: maxLaps }, (_, i) => `${labels.lap} ${i + 1}`)];
  return [header, ...log.map((e) => [
    formatDate(e.startedAt), e.name, formatStopwatch(e.total), ...lapTimes(e.splits).map(formatStopwatch),
  ])];
}
