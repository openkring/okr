import { MAX_RECENT_TIMERS, TimerPreset, TimerState } from './clock.model';

/** ms left at `now`. */
export function remaining(state: TimerState, now: number): number {
  switch (state.status) {
    case 'running': return Math.max(0, (state.endsAt ?? now) - now);
    case 'paused': return Math.max(0, state.remainingMs);
    case 'done': return 0;
    default: return state.durationMs;
  }
}

/** Share of the duration still left, 0…1 (for the progress bar). */
export function progressLeft(state: TimerState, now: number): number {
  if (state.durationMs <= 0) return 0;
  return Math.min(1, Math.max(0, remaining(state, now) / state.durationMs));
}

/** A running timer whose end has passed. */
export function hasEnded(state: TimerState, now: number): boolean {
  return state.status === 'running' && state.endsAt !== null && now >= state.endsAt;
}

export function startTimer(state: TimerState, now: number): TimerState {
  if (state.durationMs <= 0) return state;
  return { ...state, status: 'running', endsAt: now + state.durationMs, remainingMs: state.durationMs };
}

export function pauseTimer(state: TimerState, now: number): TimerState {
  if (state.status !== 'running') return state;
  return { ...state, status: 'paused', remainingMs: remaining(state, now), endsAt: null };
}

export function resumeTimer(state: TimerState, now: number): TimerState {
  if (state.status !== 'paused') return state;
  return { ...state, status: 'running', endsAt: now + state.remainingMs };
}

export function finishTimer(state: TimerState): TimerState {
  return { ...state, status: 'done', endsAt: null, remainingMs: 0 };
}

/** «Abbrechen» and the acknowledgement of a finished timer: back to the set duration. */
export function cancelTimer(state: TimerState): TimerState {
  return { ...state, status: 'idle', endsAt: null, remainingMs: state.durationMs };
}

/** Changes duration, name or sound; only while idle. */
export function configureTimer(state: TimerState, patch: Partial<Pick<TimerState, 'durationMs' | 'name' | 'sound'>>): TimerState {
  if (state.status !== 'idle' && state.status !== 'done') return state;
  const next = { ...state, ...patch, status: 'idle' as const, endsAt: null };
  return { ...next, remainingMs: next.durationMs };
}

/** «Zuletzt»: the preset moves to the top; same duration and name count as one entry. */
export function addRecent(recent: TimerPreset[], preset: TimerPreset, max = MAX_RECENT_TIMERS): TimerPreset[] {
  const same = (p: TimerPreset) => p.durationMs === preset.durationMs && p.name.trim() === preset.name.trim();
  return [{ ...preset, name: preset.name.trim() }, ...recent.filter((p) => !same(p))].slice(0, max);
}
