import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MindmapSaver } from './mindmap-saver';

describe('MindmapSaver', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('collects quick changes into one save', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const saver = new MindmapSaver(save, 1000);
    saver.touch();
    await vi.advanceTimersByTimeAsync(600);
    saver.touch();
    await vi.advanceTimersByTimeAsync(600);
    expect(save).not.toHaveBeenCalled();
    expect(saver.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(save).toHaveBeenCalledTimes(1);
    expect(saver.pending).toBe(false);
  });

  it('saves at once on flush, and only when there is something to save', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const saver = new MindmapSaver(save);
    await saver.flush();
    expect(save).not.toHaveBeenCalled();
    saver.touch();
    await saver.flush();
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed save for the next try', async () => {
    const save = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true);
    const saver = new MindmapSaver(save);
    saver.touch();
    await saver.flush();
    expect(saver.pending).toBe(true);
    await saver.flush();
    expect(saver.pending).toBe(true);
    await saver.flush();
    expect(saver.pending).toBe(false);
  });

  it('tries a failed save again on its own and reports it once', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('denied')).mockRejectedValueOnce(new Error('denied')).mockResolvedValue(true);
    const onFailed = vi.fn();
    const saver = new MindmapSaver(save, 1000, undefined, onFailed);
    saver.touch();
    await vi.advanceTimersByTimeAsync(1000 + 5_000 + 10_000);
    expect(save).toHaveBeenCalledTimes(3);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(saver.pending).toBe(false);
  });

  it('gives up after a few tries until the next change', async () => {
    const save = vi.fn().mockResolvedValue(false);
    const saver = new MindmapSaver(save, 1000);
    saver.touch();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(save).toHaveBeenCalledTimes(6);
    expect(saver.pending).toBe(true);
    saver.touch();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(7);
  });

  it('does not wait for a save that hangs without network', async () => {
    const save = vi.fn().mockReturnValueOnce(new Promise<boolean>(() => undefined)).mockResolvedValue(true);
    const saver = new MindmapSaver(save);
    saver.touch();
    void saver.flush();
    saver.touch();
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(saver.pending).toBe(true); // the first one is still open
  });
});
