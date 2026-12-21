import { EMPTY_STOPWATCH, MAX_LOG_ENTRIES, MeasurementEntry, StopwatchState } from './clock.model';

export function isRunning(state: StopwatchState): boolean {
  return state.startedAt !== null;
}

/** Elapsed ms at `now`. */
export function elapsed(state: StopwatchState, now: number): number {
  return state.accumulated + (state.startedAt !== null ? Math.max(0, now - state.startedAt) : 0);
}

export function startStopwatch(state: StopwatchState, now: number): StopwatchState {
  if (state.startedAt !== null) return state;
  return { ...state, startedAt: now, firstStartedAt: state.firstStartedAt ?? now };
}

export function stopStopwatch(state: StopwatchState, now: number): StopwatchState {
  if (state.startedAt === null) return state;
  return { ...state, accumulated: elapsed(state, now), startedAt: null };
}

/** «Runde»: records the current split; only while running. */
export function lapStopwatch(state: StopwatchState, now: number): StopwatchState {
  if (state.startedAt === null) return state;
  return { ...state, splits: [...state.splits, elapsed(state, now)] };
}

/** True when «Zurücksetzen» would lose a measurement worth logging. */
export function hasMeasurement(state: StopwatchState): boolean {
  return state.startedAt === null && state.accumulated > 0;
}

/**
 * The finished measurement for the Messprotokoll. The time after the last «Runde» counts as the final lap, so
 * the log's laps always add up to the total.
 */
export function toMeasurement(state: StopwatchState, id: string): MeasurementEntry | undefined {
  if (!hasMeasurement(state)) return undefined;
  const total = state.accumulated;
  const splits = state.splits.length && state.splits[state.splits.length - 1] < total ? [...state.splits, total] : [...state.splits];
  return { id, startedAt: state.firstStartedAt ?? Date.now(), total, splits, name: '' };
}

export function resetStopwatch(): StopwatchState {
  return { ...EMPTY_STOPWATCH, splits: [] };
}

/** Newest first, capped. */
export function addToLog(log: MeasurementEntry[], entry: MeasurementEntry, max = MAX_LOG_ENTRIES): MeasurementEntry[] {
  return [entry, ...log.filter((e) => e.id !== entry.id)].slice(0, max);
}

/** Individual lap durations from cumulative splits. */
export function lapTimes(splits: number[]): number[] {
  return splits.map((s, i) => s - (i > 0 ? splits[i - 1] : 0));
}

/**
 * Indices of the fastest and slowest lap, only once there are three or more laps (with two the
 * mark tells nothing the numbers do not). Ties: the first occurrence.
 */
export function lapExtremes(laps: number[]): { fastest: number; slowest: number } | undefined {
  if (laps.length < 3) return undefined;
  let fastest = 0;
  let slowest = 0;
  laps.forEach((lap, i) => {
    if (lap < laps[fastest]) fastest = i;
    if (lap > laps[slowest]) slowest = i;
  });
  return fastest === slowest ? undefined : { fastest, slowest };
}

/** Angle of the chronometer's second hand: one turn per 60 s. */
export function secondHandAngle(ms: number): number {
  return ((Math.max(0, ms) % 60_000) / 60_000) * 360;
}

/** Angle of the 30-minute sub-dial's hand: one turn per 30 min. */
export function minuteSubdialAngle(ms: number): number {
  return ((Math.max(0, ms) % 1_800_000) / 1_800_000) * 360;
}
