import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutoLock, clampAutoLockMinutes, effectiveAutoLockMinutes, isAutoLockMinutes } from './auto-lock';

describe('createAutoLock', () => {
  let t = 0;
  const now = () => t;
  /** advances the fake clock and the fake timers together */
  const advance = (ms: number) => {
    t += ms;
    vi.advanceTimersByTime(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    t = 1_000_000;
  });
  afterEach(() => vi.useRealTimers());

  it('locks after idleMs without activity', () => {
    const onLock = vi.fn();
    createAutoLock({ idleMs: 10_000, hiddenMs: 60_000, onLock, now });
    advance(9_999);
    expect(onLock).not.toHaveBeenCalled();
    advance(1);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('touch resets the idle timer', () => {
    const onLock = vi.fn();
    const a = createAutoLock({ idleMs: 10_000, hiddenMs: 60_000, onLock, now });
    advance(8_000);
    a.touch();
    advance(8_000);
    expect(onLock).not.toHaveBeenCalled();
    advance(2_000);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('locks on visible when the page was hidden longer than hiddenMs', () => {
    const onLock = vi.fn();
    const a = createAutoLock({ idleMs: 600_000, hiddenMs: 60_000, onLock, now });
    a.hidden();
    advance(60_001);
    expect(onLock).not.toHaveBeenCalled();
    a.visible();
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('does not lock on visible after a shorter hidden period, and counts it as activity', () => {
    const onLock = vi.fn();
    const a = createAutoLock({ idleMs: 600_000, hiddenMs: 60_000, onLock, now });
    a.hidden();
    advance(59_000);
    a.visible();
    expect(onLock).not.toHaveBeenCalled();
    advance(599_999);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('locks on visible when the idle time ran out while timers were throttled', () => {
    const onLock = vi.fn();
    const a = createAutoLock({ idleMs: 10_000, hiddenMs: 60_000, onLock, now });
    t += 20_000; // clock moved, the throttled timer did not fire
    a.visible();
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('calls onLock only once and nothing after dispose', () => {
    const onLock = vi.fn();
    const a = createAutoLock({ idleMs: 1_000, hiddenMs: 1_000, onLock, now });
    advance(1_000);
    a.touch();
    advance(5_000);
    a.hidden();
    advance(5_000);
    a.visible();
    expect(onLock).toHaveBeenCalledTimes(1);

    const b = vi.fn();
    const d = createAutoLock({ idleMs: 1_000, hiddenMs: 1_000, onLock: b, now });
    d.dispose();
    advance(5_000);
    expect(b).not.toHaveBeenCalled();
  });
});

describe('clampAutoLockMinutes', () => {
  it('keeps 1 … 60 whole minutes, defaults to 10', () => {
    expect(clampAutoLockMinutes(0)).toBe(1);
    expect(clampAutoLockMinutes(61)).toBe(60);
    expect(clampAutoLockMinutes(7.6)).toBe(8);
    expect(clampAutoLockMinutes(Number.NaN)).toBe(10);
  });
});

describe('auto-lock minutes', () => {
  it('isAutoLockMinutes: integers 1 … 60 only', () => {
    expect([1, 10, 60].every(isAutoLockMinutes)).toBe(true);
    expect([0, 61, 7.5, '10', undefined, null, Number.NaN].some(isAutoLockMinutes)).toBe(false);
  });
  it('effectiveAutoLockMinutes: device wins, then account, then 10; clamped', () => {
    expect(effectiveAutoLockMinutes({ device: 5, account: 30 })).toBe(5);
    expect(effectiveAutoLockMinutes({ account: 30 })).toBe(30);
    expect(effectiveAutoLockMinutes({})).toBe(10);
    expect(effectiveAutoLockMinutes({ account: 99 })).toBe(60);
  });
});
