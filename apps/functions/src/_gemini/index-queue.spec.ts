import { ApiError } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import { logger } from 'firebase-functions/v2';
import { ENTRY_LIMIT_MS, QUEUE_BUDGET_MS, QueueDeps, QueueEntry, makeRunGeminiIndexQueue, queueId } from './index-queue';

vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../rag/file-store', () => ({ geminiApiKey: { value: () => 'k' } }));

const entry = (n: number): QueueEntry => ({ id: `id${n}`, storagePath: `tenant/t1/rag/f${n}.pdf`, contentType: 'application/pdf', tenantId: 't1', queuedAt: '20261216120000' });

function deps(entries: QueueEntry[], over: Partial<QueueDeps> = {}): QueueDeps {
  return {
    isBlocked: vi.fn(async () => false),
    list: vi.fn(async (limit: number) => entries.slice(0, limit)),
    exists: vi.fn(async () => true),
    hasConsent: vi.fn(async () => true),
    index: vi.fn(async () => undefined),
    unindex: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    moveToBack: vi.fn(async () => undefined),
    ...over,
  };
}

describe('queueId', () => {
  it('is stable and has no slash', () => {
    expect(queueId('tenant/t1/rag/a/b.pdf')).toBe(queueId('tenant/t1/rag/a/b.pdf'));
    expect(queueId('tenant/t1/rag/a/b.pdf')).not.toContain('/');
    expect(queueId('a')).not.toBe(queueId('b'));
  });
});

describe('runGeminiIndexQueue', () => {
  it('while blocked indexes nothing and keeps all entries', async () => {
    const d = deps([entry(1)], { isBlocked: vi.fn(async () => true) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.list).not.toHaveBeenCalled();
    expect(d.index).not.toHaveBeenCalled();
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('indexes and removes an entry', async () => {
    const d = deps([entry(1)]);
    await makeRunGeminiIndexQueue(d)();
    expect(d.index).toHaveBeenCalledWith(entry(1));
    expect(d.remove).toHaveBeenCalledWith(entry(1));
  });

  it('removes an entry whose file is gone without indexing', async () => {
    const d = deps([entry(1)], { exists: vi.fn(async () => false) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.index).not.toHaveBeenCalled();
    expect(d.remove).toHaveBeenCalledWith(entry(1));
  });

  it('without consent: not indexed, older copies and the entry go', async () => {
    const d = deps([entry(1)], { hasConsent: vi.fn(async () => false) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.index).not.toHaveBeenCalled();
    expect(d.unindex).toHaveBeenCalledWith(entry(1));
    expect(d.remove).toHaveBeenCalledWith(entry(1));
  });

  it('consent unreadable: the entry stays for the next night', async () => {
    const d = deps([entry(1)], { hasConsent: vi.fn(async () => { throw new Error('unavailable'); }) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.index).not.toHaveBeenCalled();
    expect(d.remove).not.toHaveBeenCalled();
    expect(d.moveToBack).toHaveBeenCalledWith(entry(1));
  });

  it('unindexes an entry whose file is gone before it removes the entry', async () => {
    const order: string[] = [];
    const d = deps([entry(1)], {
      exists: vi.fn(async () => false),
      unindex: vi.fn(async () => { order.push('unindex'); }),
      remove: vi.fn(async () => { order.push('remove'); }),
    });
    await makeRunGeminiIndexQueue(d)();
    expect(d.unindex).toHaveBeenCalledWith(entry(1));
    expect(order).toEqual(['unindex', 'remove']);
  });

  it('keeps an entry whose file is gone when unindex fails, and runs the next', async () => {
    const d = deps([entry(1), entry(2)], {
      exists: vi.fn(async () => false),
      unindex: vi.fn(async (e: QueueEntry) => { if (e.id === 'id1') throw new Error('boom'); }),
    });
    await makeRunGeminiIndexQueue(d)();
    expect(d.remove).not.toHaveBeenCalledWith(entry(1));
    expect(d.moveToBack).toHaveBeenCalledWith(entry(1));
    expect(d.remove).toHaveBeenCalledWith(entry(2));
  });

  it('keeps a failing entry and still runs the next', async () => {
    const d = deps([entry(1), entry(2)], { index: vi.fn(async (e: QueueEntry) => { if (e.id === 'id1') throw new Error('boom'); }) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.remove).not.toHaveBeenCalledWith(entry(1));
    expect(d.remove).toHaveBeenCalledWith(entry(2));
  });

  it('moves a failing entry to the back so it does not hold back newer ones', async () => {
    const d = deps([entry(1), entry(2)], { index: vi.fn(async (e: QueueEntry) => { if (e.id === 'id1') throw new Error('boom'); }) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.moveToBack).toHaveBeenCalledWith(entry(1));
    expect(d.moveToBack).toHaveBeenCalledTimes(1);
  });

  it('stops at a refusal and keeps every entry in place', async () => {
    const d = deps([entry(1), entry(2)], { index: vi.fn(async () => { throw new ApiError({ message: 'quota', status: 429 }); }) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.index).toHaveBeenCalledTimes(1);
    expect(d.remove).not.toHaveBeenCalled();
    expect(d.moveToBack).not.toHaveBeenCalled();
  });

  it('takes the document out of the index when the file went while indexing', async () => {
    const exists = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const d = deps([entry(1)], { exists });
    await makeRunGeminiIndexQueue(d)();
    expect(d.unindex).toHaveBeenCalledWith(entry(1));
    expect(d.remove).toHaveBeenCalledWith(entry(1));
  });

  it('handles at most 50 entries per night', async () => {
    const d = deps(Array.from({ length: 80 }, (_, i) => entry(i)));
    await makeRunGeminiIndexQueue(d)();
    expect(d.list).toHaveBeenCalledWith(50);
    expect(d.index).toHaveBeenCalledTimes(50);
  });
});

describe('runGeminiIndexQueue time limits', () => {
  it('stops starting entries when the budget has run out and says how many are left', async () => {
    let clock = 0;
    const d = deps(Array.from({ length: 10 }, (_, i) => entry(i)), {
      index: vi.fn(async () => { clock += 50_000; }),
    });
    await makeRunGeminiIndexQueue(d, { now: () => clock })();
    expect(d.index).toHaveBeenCalledTimes(3); // 0 s, 50 s, 100 s start; at 150 s the 120 s budget is gone
    expect(d.remove).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { left: 7 });
  });

  it('an entry that outlasts its limit goes to the back, the next one still runs', async () => {
    const d = deps([entry(1), entry(2)], {
      index: vi.fn((e: QueueEntry) => (e.id === 'id1' ? new Promise<void>(() => undefined) : Promise.resolve())),
    });
    await makeRunGeminiIndexQueue(d, { entryLimitMs: 20 })();
    expect(d.moveToBack).toHaveBeenCalledWith(entry(1));
    expect(d.remove).not.toHaveBeenCalledWith(entry(1));
    expect(d.remove).toHaveBeenCalledWith(entry(2));
  });

  it('has a budget of 120 s and a limit of 60 s per entry', () => {
    expect(QUEUE_BUDGET_MS).toBe(120_000);
    expect(ENTRY_LIMIT_MS).toBe(60_000);
  });
});
