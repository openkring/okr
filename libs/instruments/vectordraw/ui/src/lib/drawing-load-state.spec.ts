import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DrawingChangeDebouncer } from './drawing-change-debouncer';
import { DrawingLoadState, DrawingLoadTarget } from './drawing-load-state';

type Doc = { name: string };
const target = (name: string, snapshot = `${name}-objects`): DrawingLoadTarget<Doc> => ({ base: { name }, snapshot });

describe('DrawingLoadState', () => {
  let emit: ReturnType<typeof vi.fn<() => void>>;
  let changes: DrawingChangeDebouncer;
  let state: DrawingLoadState<Doc>;

  beforeEach(() => {
    vi.useFakeTimers();
    emit = vi.fn<() => void>();
    changes = new DrawingChangeDebouncer(3000, emit);
    state = new DrawingLoadState<Doc>(changes);
  });
  afterEach(() => vi.useRealTimers());

  it('single load success commits the loaded document and ends loading', () => {
    const seq = state.begin(() => undefined);
    expect(state.loading).toBe(true);
    expect(state.succeed(seq, target('A'))).toBe(true);
    expect(state.loading).toBe(false);
    expect(state.committed).toEqual(target('A'));
  });

  it('a failing first load has no revert target: the error is rethrown', () => {
    const seq = state.begin(() => undefined);
    expect(state.fail(seq)).toEqual({ kind: 'rethrow' });
  });

  it('single load failure reverts to the committed document (including later edits)', () => {
    state.succeed(state.begin(() => undefined), target('O'));
    const edited = target('O', 'O-edited');
    const seq = state.begin(() => edited);
    expect(state.fail(seq)).toEqual({ kind: 'revert', target: edited });
    expect(state.loading).toBe(true);   // the revert itself is still running
    expect(state.reverted(seq)).toBe(true);
    expect(state.loading).toBe(false);
    expect(state.committed).toEqual(edited);
  });

  it('A superseded by B, B fails: reverts to the last committed document, never to A', () => {
    state.succeed(state.begin(() => undefined), target('O'));
    const current = vi.fn(() => target('O'));
    const a = state.begin(current);
    // B starts while A is half loaded: the canvas must not be asked for a snapshot
    const halfLoaded = vi.fn(() => target('A', 'A-half'));
    const b = state.begin(halfLoaded);
    expect(halfLoaded).not.toHaveBeenCalled();
    expect(state.isCurrent(a)).toBe(false);
    expect(state.fail(a)).toEqual({ kind: 'stale' });
    expect(state.fail(b)).toEqual({ kind: 'revert', target: target('O') });
    expect(state.reverted(b)).toBe(true);
    expect(state.committed).toEqual(target('O'));
    expect(state.loading).toBe(false);
  });

  it('A superseded by B, A finishes late: ignored, B stays in charge', () => {
    const a = state.begin(() => undefined);
    const b = state.begin(() => undefined);
    expect(state.succeed(a, target('A'))).toBe(false);
    expect(state.loading).toBe(true);
    expect(state.committed).toBeUndefined();
    expect(state.succeed(b, target('B'))).toBe(true);
    expect(state.committed).toEqual(target('B'));
    expect(state.succeed(a, target('A'))).toBe(false);
    expect(state.committed).toEqual(target('B'));
  });

  it('a revert superseded by a newer load is ignored', () => {
    state.succeed(state.begin(() => undefined), target('O'));
    const a = state.begin(() => target('O'));
    state.fail(a);
    const b = state.begin(() => target('X'));   // started during A's revert: target stays O
    expect(state.reverted(a)).toBe(false);
    expect(state.loading).toBe(true);
    expect(state.fail(b)).toEqual({ kind: 'revert', target: target('O') });
  });

  it('flush / undo / emit / markSaved are blocked while loading and allowed after', () => {
    expect(state.idle).toBe(true);
    const seq = state.begin(() => undefined);
    expect(state.idle).toBe(false);
    state.succeed(seq, target('A'));
    expect(state.idle).toBe(true);
    const failing = state.begin(() => target('A'));
    state.fail(failing);
    expect(state.idle).toBe(false);   // still reverting
    state.reverted(failing);
    expect(state.idle).toBe(true);
  });

  it('abandon ends the current load without committing (aborted load, failed revert)', () => {
    state.succeed(state.begin(() => undefined), target('O'));
    const seq = state.begin(() => target('O'));
    state.abandon(seq);
    expect(state.loading).toBe(false);
    expect(state.committed).toEqual(target('O'));
  });

  it('drops a pending edit when a load starts', () => {
    changes.schedule();
    state.begin(() => undefined);
    vi.advanceTimersByTime(5000);
    expect(emit).not.toHaveBeenCalled();
    expect(changes.pending).toBe(false);
  });
});
