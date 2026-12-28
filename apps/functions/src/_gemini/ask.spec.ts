import { ApiError } from '@google/genai';
import { logger } from 'firebase-functions/v2';
import { GeminiControlDoc, GeminiUsageDoc } from '@okr/shared-models';
import { makeAskGemini, makeIsGeminiBlocked, makeRecordGeminiRefusal } from './ask';
import type { GeminiStore } from './store';
import { UsageChange, applyAndClaim, applyUsage } from './usage.util';

vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const DEC = Date.UTC(2026, 11, 16, 12, 0, 0);
const call = { tenantId: 't1', uid: 'u1', feature: 'receipts', apiKey: 'SECRET-KEY', request: { model: 'gemini-3.6-flash', contents: 'SECRET-PROMPT' } } as const;
const answer = { usageMetadata: { promptTokenCount: 1_000_000, candidatesTokenCount: 1_000_000 } } as never;

function memoryStore(control?: Partial<GeminiControlDoc>, initial: Record<string, GeminiUsageDoc> = {}) {
  const docs: Record<string, GeminiUsageDoc> = { ...initial };
  const store = {
    docs,
    read: vi.fn(async (month: string) => ({ control: control as GeminiControlDoc | undefined, usage: docs[month] })),
    record: vi.fn(async (month: string, change: UsageChange) => {
      docs[month] = applyAndClaim(docs[month], control, month, change, '20261216120000');
    }),
  };
  return store;
}

function make(store: GeminiStore, generate: () => Promise<never>, now = () => DEC) {
  return makeAskGemini({ store, now, mayUseAi: async (uid) => uid === 'u1', generate });
}

describe('makeAskGemini', () => {
  beforeEach(() => vi.clearAllMocks());

  it('blocked: no call, counted as answered without Gemini', async () => {
    const store = memoryStore({ manualBlock: true });
    const generate = vi.fn();
    const result = await make(store, generate)(call);
    expect(result).toEqual({ blocked: true });
    expect(generate).not.toHaveBeenCalled();
    expect(store.docs['2026-12'].cells['t1']['receipts']?.withoutAi).toBe(1);
  });

  it.each([['without consent', 'u2'], ['without a person', undefined]])('%s: no call, and nothing counted', async (_name, uid) => {
    const store = memoryStore();
    const generate = vi.fn();
    expect(await make(store, generate)({ ...call, uid })).toEqual({ blocked: true });
    expect(generate).not.toHaveBeenCalled();
    expect(store.record).not.toHaveBeenCalled();
  });

  it('blocks at the budget', async () => {
    const store = memoryStore({ budgetChf: 1, usdChf: 1 }, { '2026-12': applyUsage(undefined, '2026-12', { kind: 'call', tenantId: 'x', feature: 'receipts', tokens: { inputTokens: 0, cachedTokens: 0, outputTokens: 0 }, costUsd: 1 }) });
    const generate = vi.fn();
    expect(await make(store, generate)(call)).toEqual({ blocked: true });
    expect(generate).not.toHaveBeenCalled();
  });

  it('an unreadable control document blocks', async () => {
    const store = memoryStore();
    store.read.mockRejectedValue(new Error('unavailable'));
    const generate = vi.fn();
    expect(await make(store, generate)(call)).toEqual({ blocked: true });
    expect(generate).not.toHaveBeenCalled();
  });

  it('a missing control document or budget 0 only counts', async () => {
    const generate = vi.fn().mockResolvedValue(answer);
    expect((await make(memoryStore(), generate)(call)).blocked).toBe(false);
    expect((await make(memoryStore({ budgetChf: 0 }), generate)(call)).blocked).toBe(false);
  });

  it('records the cost before it returns', async () => {
    const store = memoryStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const apply = store.record.getMockImplementation() as GeminiStore['record'];
    store.record.mockImplementation(async (month, change) => {
      await gate;
      return apply(month, change);
    });
    let settled = false;
    const pending = make(store, async () => answer)(call).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.record).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    release();
    const result = await pending;
    expect(settled).toBe(true);
    expect(result).toEqual({ blocked: false, response: answer });
    const cell = store.docs['2026-12'].cells['t1']['receipts'];
    expect(cell).toMatchObject({ calls: 1, inputTokens: 1_000_000, outputTokens: 1_000_000, costUsd: 4.5 });
  });

  it('still answers when recording fails twice', async () => {
    const store = memoryStore();
    store.record.mockRejectedValue(new Error('down'));
    const result = await make(store, async () => answer)(call);
    expect(result).toEqual({ blocked: false, response: answer });
    expect(store.record).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error).mock.calls[0][0]).toBe('gemini usage not recorded');
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toMatch(/SECRET-KEY|SECRET-PROMPT/);
  });

  it('retries once and records when the first attempt fails', async () => {
    const store = memoryStore();
    store.record.mockRejectedValueOnce(new Error('blip'));
    await make(store, async () => answer)(call);
    expect(store.docs['2026-12'].cells['t1']['receipts']?.calls).toBe(1);
  });

  it('a failing withoutAi count does not throw', async () => {
    const store = memoryStore({ manualBlock: true });
    store.record.mockRejectedValue(new Error('down'));
    expect(await make(store, vi.fn())(call)).toEqual({ blocked: true });
  });

  it('books a call in the month and at the price it started', async () => {
    const store = memoryStore();
    let t = Date.UTC(2026, 11, 31, 23, 59, 0);
    const ask = make(store, async () => { t = Date.UTC(2027, 0, 1, 0, 0, 30); return answer; }, () => t);
    await ask(call);
    expect(store.docs['2026-12'].cells['t1']['receipts']?.costUsd).toBe(4.5);
    expect(store.docs['2027-01']).toBeUndefined();
  });

  it('two parallel calls across 80 % claim one warning and count both', async () => {
    const store = memoryStore({ budgetChf: 10, usdChf: 1 });
    const ask = make(store, async () => answer);
    await Promise.all([ask(call), ask(call)]);
    expect(store.docs['2026-12'].warnings).toHaveLength(1);
    expect(store.docs['2026-12'].cells['t1']['receipts']?.calls).toBe(2);
  });

  it.each([402, 429])('%i from Google answers blocked and marks the day', async (status) => {
    const store = memoryStore();
    const result = await make(store, async () => { throw new ApiError({ message: 'no', status }); })(call);
    expect(result).toEqual({ blocked: true });
    expect(store.docs['2026-12'].refusedDays).toEqual(['20261216']);
    expect(store.docs['2026-12'].cells['t1']['receipts']?.withoutAi).toBe(1);
  });

  it('books the refused day of the call start, across month end', async () => {
    const store = memoryStore();
    let t = Date.UTC(2026, 11, 31, 23, 59, 0);
    await make(store, async () => { t = Date.UTC(2027, 0, 1, 0, 0, 30); throw new ApiError({ message: 'no', status: 429 }); }, () => t)(call);
    expect(store.docs['2026-12'].refusedDays).toEqual(['20261231']);
    expect(store.docs['2027-01']).toBeUndefined();
  });

  it('any other Google error is thrown unchanged', async () => {
    const err = new ApiError({ message: 'boom', status: 500 });
    await expect(make(memoryStore(), async () => { throw err; })(call)).rejects.toBe(err);
    const plain = new Error('network');
    await expect(make(memoryStore(), async () => { throw plain; })(call)).rejects.toBe(plain);
  });

  it('an unknown model costs the highest price and is marked', async () => {
    const store = memoryStore();
    await make(store, async () => answer)({ ...call, request: { ...call.request, model: 'gemini-9' } });
    expect(store.docs['2026-12'].cells['t1']['receipts']?.costUsd).toBe(9);
    expect(store.docs['2026-12'].unpricedModels).toEqual(['gemini-9']);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('without a price'), { model: 'gemini-9' });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/SECRET-KEY|SECRET-PROMPT/);
  });
});

describe('makeAskGemini without usage data', () => {
  beforeEach(() => vi.clearAllMocks());

  it('books the call at 0 and warns with tenant, feature and model only', async () => {
    const store = memoryStore();
    const result = await make(store, async () => ({}) as never)(call);
    expect(result.blocked).toBe(false);
    expect(store.docs['2026-12'].cells['t1']['receipts']?.costUsd).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('without usage data'), { tenantId: 't1', feature: 'receipts', model: 'gemini-3.6-flash' });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/SECRET-KEY|SECRET-PROMPT/);
  });

  it('does not warn when the answer carries usage data', async () => {
    await make(memoryStore(), async () => answer)(call);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('makeIsGeminiBlocked', () => {
  const mayUseAi = async (uid: string | undefined) => uid === 'u1';

  it('reports status, unreadable = blocked, and counts on request', async () => {
    const store = memoryStore({ manualBlock: true });
    const isBlocked = makeIsGeminiBlocked({ store, now: () => DEC, mayUseAi });
    expect(await isBlocked()).toBe(true);
    expect(store.record).not.toHaveBeenCalled();
    expect(await isBlocked({ tenantId: 't1', uid: 'u1', feature: 'assistant' })).toBe(true);
    expect(store.docs['2026-12'].cells['t1']['assistant']?.withoutAi).toBe(1);
    expect(await makeIsGeminiBlocked({ store: memoryStore(), now: () => DEC, mayUseAi })()).toBe(false);
    const broken = memoryStore();
    broken.read.mockRejectedValue(new Error('x'));
    expect(await makeIsGeminiBlocked({ store: broken, now: () => DEC, mayUseAi })()).toBe(true);
  });

  it('a person without consent: blocked and not counted; indexing asks for the budget only', async () => {
    const store = memoryStore();
    const isBlocked = makeIsGeminiBlocked({ store, now: () => DEC, mayUseAi });
    expect(await isBlocked({ tenantId: 't1', uid: 'u2', feature: 'assistant' })).toBe(true);
    expect(await isBlocked({ tenantId: 't1', uid: undefined, feature: 'assistant' })).toBe(true);
    expect(store.record).not.toHaveBeenCalled();
    expect(await isBlocked()).toBe(false);
    expect(await isBlocked({ tenantId: 't1', uid: 'u1', feature: 'assistant' })).toBe(false);
  });
});

describe('makeRecordGeminiRefusal', () => {
  it('counts one answer without Gemini, with the refused day', async () => {
    const store = memoryStore();
    await makeRecordGeminiRefusal({ store, now: () => DEC })({ tenantId: 't1', feature: 'assistant' });
    expect(store.record).toHaveBeenCalledTimes(1);
    expect(store.docs['2026-12'].cells['t1']['assistant']?.withoutAi).toBe(1);
    expect(store.docs['2026-12'].refusedDays).toEqual(['20261216']);
  });
});
