import { beforeEach, describe, expect, it, vi } from 'vitest';

const { warn, error } = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: { warn, error, info: vi.fn() } }));

import { RateDeps, makeRunGeminiRate, pickNewestUsdChf, rateIdRange } from './rate';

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

const row = (over: Record<string, unknown> = {}) => ({ source: 'snb', fromCurrency: 'USD', toCurrency: 'CHF', rate: 0.84, date: '20261031', ...over });

describe('pickNewestUsdChf', () => {
  it('takes the newest valid row whatever the order', () => {
    expect(pickNewestUsdChf([row({ date: '20261130', rate: 0.8397 }), row({ date: '20261031' }), row({ date: '20260930' })])).toEqual({ rate: 0.8397, date: '20261130' });
    expect(pickNewestUsdChf([row({ date: '20260930' }), row({ date: '20261130', rate: 0.8397 }), row({ date: '20261031' })])?.date).toBe('20261130');
  });

  it('skips a row of another source, direction or an invalid rate or date', () => {
    const rows = [
      row({ date: '20261231', source: 'manual' }), row({ date: '20261231', fromCurrency: 'CHF', toCurrency: 'USD' }),
      row({ date: '20261231', rate: 0 }), row({ date: '20261231', rate: -1 }), row({ date: '20261231', rate: NaN }),
      row({ date: '20261231', rate: '0.9' }), row({ date: 'x' }), row({ date: '20261130', rate: 0.8397 }),
    ];
    expect(pickNewestUsdChf(rows)).toEqual({ rate: 0.8397, date: '20261130' });
  });

  it('gives nothing for an empty or fully invalid list', () => {
    expect(pickNewestUsdChf([])).toBeUndefined();
    expect(pickNewestUsdChf([row({ rate: 0 })])).toBeUndefined();
  });
});

describe('rateIdRange', () => {
  it('runs ascending from about 24 months ago to the end of the USD-CHF prefix', () => {
    expect(rateIdRange(Date.UTC(2026, 11, 17))).toEqual({ from: 'USD-CHF-20250101', to: 'USD-CHF.' });
  });
});
