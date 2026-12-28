import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundRefresh, keepUnchanged } from './background-refresh.util';

type Item = { okey: string; name: string; tenants?: string[] };
const a: Item = { okey: 'a', name: 'Anna', tenants: ['t'] };
const b: Item = { okey: 'b', name: 'Beat' };

describe('keepUnchanged', () => {
  it('returns the current list itself when nothing changed', () => {
    const current = [a, b];
    expect(keepUnchanged(current, [structuredClone(a), structuredClone(b)])).toBe(current);
  });

  it('keeps unchanged items as the same object and takes changed and new ones', () => {
    const result = keepUnchanged([a, b], [structuredClone(a), { okey: 'b', name: 'Bea' }, { okey: 'c', name: 'Cla' }]);
    expect(result[0]).toBe(a);
    expect(result.map(i => i.name)).toEqual(['Anna', 'Bea', 'Cla']);
  });

  it('drops an item that is gone', () => {
    expect(keepUnchanged([a, b], [structuredClone(b)])).toEqual([b]);
  });
});

describe('BackgroundRefresh', () => {
  let shown: Item[];
  let now: number;
  const read = vi.fn<() => Promise<Item[]>>();
  const apply = vi.fn((items: Item[]) => { shown = items; });
  const create = () => new BackgroundRefresh<Item>({ read, current: () => shown, apply, now: () => now, timeoutMs: 1000 });

  beforeEach(() => {
    shown = [a];
    now = 100_000;
    read.mockReset().mockResolvedValue([structuredClone(a), b]);
    apply.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('shows a person somebody else added once the copy is old enough', async () => {
    const refresh = create();
    refresh.loadFinished(refresh.loadStarted());
    now += 59_000;
    await refresh.refresh(60_000);
    expect(read).not.toHaveBeenCalled();
    now += 1_000;
    await refresh.refresh(60_000);
    expect(shown).toEqual([a, b]);
    await refresh.refresh(60_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does nothing before the first load has answered', async () => {
    const refresh = create();
    refresh.loadStarted();
    await refresh.refresh(0);
    expect(read).not.toHaveBeenCalled();
  });

  it('reads once for simultaneous triggers', async () => {
    const refresh = create();
    refresh.loadFinished(refresh.loadStarted());
    await Promise.all([refresh.refresh(0), refresh.refresh(0)]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps the list when the read fails, and tries again on the next trigger', async () => {
    const refresh = create();
    refresh.loadFinished(refresh.loadStarted());
    now += 60_000;
    read.mockRejectedValueOnce(new Error('unavailable'));
    await refresh.refresh(60_000);
    expect(shown).toEqual([a]);
    await refresh.refresh(60_000);
    expect(shown).toEqual([a, b]);
  });

  it('gives up a read that never answers, so later triggers are not blocked', async () => {
    vi.useFakeTimers();
    const refresh = create();
    refresh.loadFinished(refresh.loadStarted());
    read.mockReturnValueOnce(new Promise(() => undefined));
    const hanging = refresh.refresh(0);
    await vi.advanceTimersByTimeAsync(1000);
    await hanging;
    expect(apply).not.toHaveBeenCalled();
    await refresh.refresh(0);
    expect(shown).toEqual([a, b]);
  });

  it('drops an answer that a full load has overtaken', async () => {
    const refresh = create();
    refresh.loadFinished(refresh.loadStarted());
    let answer: (items: Item[]) => void = () => undefined;
    read.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const running = refresh.refresh(0);
    refresh.loadStarted();
    answer([b]);
    await running;
    expect(apply).not.toHaveBeenCalled();
  });
});
