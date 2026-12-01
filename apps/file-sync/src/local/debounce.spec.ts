import { describe, expect, it } from 'vitest';

import { StableFileQueue } from './debounce';

type Stat = { size: number; mtimeMs: number };

function setup() {
  let t = 0;
  const files = new Map<string, Stat>();
  const queue = new StableFileQueue(5000, async (p) => files.get(p), () => t);
  return { queue, files, at: (ms: number) => (t = ms) };
}

describe('StableFileQueue', () => {
  it('returns only the real file once, never the lock file, after it has been stable', async () => {
    const { queue, files, at } = setup();
    at(0);
    files.set('~$Budget.xlsx', { size: 1, mtimeMs: 0 });
    files.set('Budget.xlsx', { size: 10, mtimeMs: 0 });
    queue.touch('~$Budget.xlsx');
    queue.touch('Budget.xlsx');
    at(1000);
    queue.touch('Budget.xlsx');
    at(2000);
    queue.touch('Budget.xlsx');
    files.delete('~$Budget.xlsx');
    queue.touch('~$Budget.xlsx');
    at(6000);
    expect(await queue.takeStable()).toEqual(['Budget.xlsx']);
    expect(await queue.takeStable()).toEqual([]);
  });

  it('keeps a file back while its size or mtime still changes', async () => {
    const { queue, files, at } = setup();
    files.set('a.docx', { size: 1, mtimeMs: 0 });
    queue.touch('a.docx');
    at(4000);
    expect(await queue.takeStable()).toEqual([]);
    files.set('a.docx', { size: 2, mtimeMs: 4000 });
    at(6000);
    expect(await queue.takeStable()).toEqual([]);
    at(9000);
    expect(await queue.takeStable()).toEqual([]);
    at(11000);
    expect(await queue.takeStable()).toEqual(['a.docx']);
  });

  it('drops a path that vanished before it was stable', async () => {
    const { queue, files, at } = setup();
    files.set('gone.docx', { size: 1, mtimeMs: 0 });
    queue.touch('gone.docx');
    files.delete('gone.docx');
    at(6000);
    expect(await queue.takeStable()).toEqual([]);
    files.set('gone.docx', { size: 1, mtimeMs: 0 });
    expect(await queue.takeStable()).toEqual([]);
  });

  it('treats a future mtime as now, so the file is not stuck', async () => {
    const { queue, files, at } = setup();
    at(1000);
    files.set('future.docx', { size: 1, mtimeMs: 10 * 60 * 1000 });
    queue.touch('future.docx');
    expect(await queue.takeStable()).toEqual([]);
    at(6000);
    expect(await queue.takeStable()).toEqual(['future.docx']);
  });
});
