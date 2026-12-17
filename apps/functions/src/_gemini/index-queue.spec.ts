import { describe, expect, it, vi } from 'vitest';
import { QueueDeps, QueueEntry, makeRunGeminiIndexQueue, queueId } from './index-queue';

vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../rag/file-store', () => ({ geminiApiKey: { value: () => 'k' } }));

const entry = (n: number): QueueEntry => ({ id: `id${n}`, storagePath: `tenant/t1/rag/f${n}.pdf`, contentType: 'application/pdf', tenantId: 't1', queuedAt: '20261216120000' });

function deps(entries: QueueEntry[], over: Partial<QueueDeps> = {}): QueueDeps {
  return {
    isBlocked: vi.fn(async () => false),
    list: vi.fn(async (limit: number) => entries.slice(0, limit)),
    exists: vi.fn(async () => true),
    index: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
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
    expect(d.remove).toHaveBeenCalledWith('id1');
  });

  it('removes an entry whose file is gone without indexing', async () => {
    const d = deps([entry(1)], { exists: vi.fn(async () => false) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.index).not.toHaveBeenCalled();
    expect(d.remove).toHaveBeenCalledWith('id1');
  });

  it('keeps a failing entry and still runs the next', async () => {
    const d = deps([entry(1), entry(2)], { index: vi.fn(async (e: QueueEntry) => { if (e.id === 'id1') throw new Error('boom'); }) });
    await makeRunGeminiIndexQueue(d)();
    expect(d.remove).not.toHaveBeenCalledWith('id1');
    expect(d.remove).toHaveBeenCalledWith('id2');
  });

  it('handles at most 50 entries per night', async () => {
    const d = deps(Array.from({ length: 80 }, (_, i) => entry(i)));
    await makeRunGeminiIndexQueue(d)();
    expect(d.list).toHaveBeenCalledWith(50);
    expect(d.index).toHaveBeenCalledTimes(50);
  });
});
