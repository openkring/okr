import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DrawingChangeDebouncer } from './drawing-change-debouncer';

describe('DrawingChangeDebouncer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('emits once after the last schedule', () => {
    const emit = vi.fn();
    const d = new DrawingChangeDebouncer(3000, emit);
    d.schedule();
    vi.advanceTimersByTime(2000);
    d.schedule();
    vi.advanceTimersByTime(2999);
    expect(emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(d.pending).toBe(false);
  });

  it('flush emits a pending change at once and not again later', () => {
    const emit = vi.fn();
    const d = new DrawingChangeDebouncer(3000, emit);
    d.schedule();
    expect(d.pending).toBe(true);
    expect(d.flush()).toBe(true);
    expect(emit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('flush without a pending change does nothing', () => {
    const emit = vi.fn();
    expect(new DrawingChangeDebouncer(3000, emit).flush()).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it('cancel drops a pending change', () => {
    const emit = vi.fn();
    const d = new DrawingChangeDebouncer(3000, emit);
    d.schedule();
    d.cancel();
    vi.advanceTimersByTime(5000);
    expect(emit).not.toHaveBeenCalled();
    expect(d.flush()).toBe(false);
  });
});
