import { beforeEach, describe, expect, it, vi } from 'vitest';

const { warn, error } = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: { warn, error, info: vi.fn() } }));

import { RateDeps, makeRunGeminiRate } from './rate';

const deps = (newest: { rate: number; date: string } | undefined): RateDeps & { save: ReturnType<typeof vi.fn> } => ({
  newestUsdChf: vi.fn(async () => newest),
  save: vi.fn(async () => undefined),
});

beforeEach(() => vi.clearAllMocks());

describe('runGeminiRate', () => {
  it('copies the newest USD to CHF rate and its date', async () => {
    const d = deps({ rate: 0.8397, date: '20261130' });
    await makeRunGeminiRate(d)();
    expect(d.save).toHaveBeenCalledWith(0.8397, '20261130');
  });

  it('leaves the stored rate alone and warns when there is no row', async () => {
    const d = deps(undefined);
    await makeRunGeminiRate(d)();
    expect(d.save).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it.each([0, -1, NaN, Infinity])('never stores an invalid rate (%s)', async (rate) => {
    const d = deps({ rate, date: '20261130' });
    await makeRunGeminiRate(d)();
    expect(d.save).not.toHaveBeenCalled();
    expect(warn.mock.calls.length + error.mock.calls.length).toBeGreaterThan(0);
  });
});
