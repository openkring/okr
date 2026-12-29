import { describe, expect, it, vi } from 'vitest';
import { errorInfo, isCopyOf, makeHandleCreated, makeHandleDeleted, makeReplaceIndexed } from './index-replace';

vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

describe('errorInfo', () => {
  it('keeps message and status, nothing else', () => {
    const err = Object.assign(new Error('boom'), { status: 429, config: { url: 'https://x/?key=SECRET' } });
    expect(errorInfo(err)).toEqual({ message: 'boom', status: 429 });
  });
});

describe('makeReplaceIndexed', () => {
  it('uploads first and removes every old copy after', async () => {
    const order: string[] = [];
    await makeReplaceIndexed({
      listCopies: async () => ['a', 'b'],
      upload: async () => void order.push('upload'),
      removeCopy: async (n) => void order.push(`rm ${n}`),
    })();
    expect(order).toEqual(['upload', 'rm a', 'rm b']);
  });

  it('a failed upload keeps the old copy', async () => {
    const removeCopy = vi.fn();
    await expect(makeReplaceIndexed({ listCopies: async () => ['a'], upload: async () => { throw new Error('no'); }, removeCopy })()).rejects.toThrow('no');
    expect(removeCopy).not.toHaveBeenCalled();
  });

  it('a failing removal does not fail the indexing and the next copy is still removed', async () => {
    const removeCopy = vi.fn(async (n: string) => { if (n === 'a') throw new Error('x'); });
    await makeReplaceIndexed({ listCopies: async () => ['a', 'b'], upload: async () => undefined, removeCopy })();
    expect(removeCopy).toHaveBeenCalledWith('b');
  });
});

describe('makeHandleDeleted', () => {
  const make = (fileExists: () => Promise<boolean>) => {
    const removeQueueEntry = vi.fn(async () => undefined);
    const removeCopies = vi.fn(async () => undefined);
    return { removeQueueEntry, removeCopies, run: makeHandleDeleted({ fileExists, removeQueueEntry, removeCopies }) };
  };

  it('does nothing when the path still holds a file (overwrite: DELETE after or before FINALIZE, blocked or not)', async () => {
    const m = make(async () => true);
    await m.run();
    expect(m.removeQueueEntry).not.toHaveBeenCalled();
    expect(m.removeCopies).not.toHaveBeenCalled();
  });

  it('removes the queue entry and the copies when the file is gone', async () => {
    const m = make(async () => false);
    await m.run();
    expect(m.removeQueueEntry).toHaveBeenCalled();
    expect(m.removeCopies).toHaveBeenCalled();
  });

  it('does nothing when the exists check fails', async () => {
    const m = make(async () => { throw new Error('net'); });
    await m.run();
    expect(m.removeQueueEntry).not.toHaveBeenCalled();
    expect(m.removeCopies).not.toHaveBeenCalled();
  });

  it('a failing queue removal still removes the copies', async () => {
    const m = make(async () => false);
    m.removeQueueEntry.mockRejectedValue(new Error('x'));
    await m.run();
    expect(m.removeCopies).toHaveBeenCalled();
  });
});

describe('makeHandleCreated', () => {
  const make = (over: Partial<Parameters<typeof makeHandleCreated>[0]> = {}) => {
    const deps = {
      fits: vi.fn(() => true),
      hasConsent: vi.fn(async () => true),
      removeCopies: vi.fn(async () => undefined),
      isBlocked: vi.fn(async () => false),
      enqueue: vi.fn(async () => undefined),
      index: vi.fn(async () => undefined),
      isRefusal: vi.fn(() => false),
      recordIndexed: vi.fn(async () => undefined),
      removeQueueEntry: vi.fn(async () => undefined),
      ...over,
    };
    return { deps, run: makeHandleCreated(deps) };
  };

  it('without consent: neither indexed nor queued, older copies and the queue entry go', async () => {
    const m = make({ hasConsent: vi.fn(async () => false), isBlocked: vi.fn(async () => true) });
    await m.run();
    expect(m.deps.index).not.toHaveBeenCalled();
    expect(m.deps.enqueue).not.toHaveBeenCalled();
    expect(m.deps.removeCopies).toHaveBeenCalled();
    expect(m.deps.removeQueueEntry).toHaveBeenCalled();
  });

  it('too large: neither indexed nor queued, older copies and the queue entry go', async () => {
    const m = make({ fits: vi.fn(() => false) });
    await m.run();
    expect(m.deps.index).not.toHaveBeenCalled();
    expect(m.deps.enqueue).not.toHaveBeenCalled();
    expect(m.deps.removeCopies).toHaveBeenCalled();
    expect(m.deps.removeQueueEntry).toHaveBeenCalled();
  });

  it('without consent, older copies cannot be removed: queued, the night job removes them', async () => {
    const m = make({ hasConsent: vi.fn(async () => false), removeCopies: vi.fn(async () => { throw new Error('503'); }) });
    await m.run();
    expect(m.deps.index).not.toHaveBeenCalled();
    expect(m.deps.enqueue).toHaveBeenCalled();
  });

  it('consent unreadable: queued, the night job asks again', async () => {
    const m = make({ hasConsent: vi.fn(async () => { throw new Error('unavailable'); }) });
    await m.run();
    expect(m.deps.index).not.toHaveBeenCalled();
    expect(m.deps.enqueue).toHaveBeenCalled();
    expect(m.deps.removeCopies).not.toHaveBeenCalled();
  });

  it('blocked: queues, does not index', async () => {
    const m = make({ isBlocked: vi.fn(async () => true) });
    await m.run();
    expect(m.deps.enqueue).toHaveBeenCalled();
    expect(m.deps.index).not.toHaveBeenCalled();
  });

  it('indexed: counts it and removes the queue entry', async () => {
    const m = make();
    await m.run();
    expect(m.deps.recordIndexed).toHaveBeenCalled();
    expect(m.deps.removeQueueEntry).toHaveBeenCalled();
    expect(m.deps.enqueue).not.toHaveBeenCalled();
  });

  it('refused: queues', async () => {
    const m = make({ index: vi.fn(async () => { throw new Error('402'); }), isRefusal: vi.fn(() => true) });
    await m.run();
    expect(m.deps.enqueue).toHaveBeenCalled();
    expect(m.deps.recordIndexed).not.toHaveBeenCalled();
  });

  it('other failure: neither queued nor counted, does not throw', async () => {
    const m = make({ index: vi.fn(async () => { throw new Error('x'); }) });
    await m.run();
    expect(m.deps.enqueue).not.toHaveBeenCalled();
    expect(m.deps.recordIndexed).not.toHaveBeenCalled();
  });

  it('a failing queue removal after indexing is only logged', async () => {
    const m = make({ removeQueueEntry: vi.fn(async () => { throw new Error('x'); }) });
    await expect(m.run()).resolves.toBeUndefined();
  });
});

describe('isCopyOf', () => {
  const meta = (scope: string) => [{ key: 'scope', stringValue: scope }];
  it('matches name and scope', () => {
    expect(isCopyOf({ displayName: 'a.pdf', customMetadata: meta('statuten') }, 'tenant/t1/rag/statuten/a.pdf')).toBe(true);
    expect(isCopyOf({ displayName: 'a.pdf' }, 'tenant/t1/rag/a.pdf')).toBe(true);
  });
  it('a same-named file in another scope stays', () => {
    expect(isCopyOf({ displayName: 'a.pdf', customMetadata: meta('statuten') }, 'tenant/t1/rag/a.pdf')).toBe(false);
    expect(isCopyOf({ displayName: 'a.pdf' }, 'tenant/t1/rag/statuten/a.pdf')).toBe(false);
    expect(isCopyOf({ displayName: 'a.pdf', customMetadata: meta('alt') }, 'tenant/t1/rag/statuten/a.pdf')).toBe(false);
  });
  it('another name is no copy', () => {
    expect(isCopyOf({ displayName: 'b.pdf' }, 'tenant/t1/rag/a.pdf')).toBe(false);
  });
});
