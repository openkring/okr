import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { acquireLock, lockPath, processAlive } from './lock';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'file-sync-lock-'));
  file = path.join(dir, 'sub/file-sync.lock');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('lock', () => {
  it('sits next to the config', () => {
    expect(lockPath('~/Library/Application Support/Kring/file-sync.json', '/Users/x')).toBe('/Users/x/Library/Application Support/Kring/file-sync.lock');
  });

  it('is created with pid and start time, and a second taker is refused while the first lives', () => {
    const first = acquireLock(file, { pid: 10, now: () => 5, isAlive: () => true });
    expect(first.ok).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pid: 10, startedAt: 5 });
    expect(acquireLock(file, { pid: 11, isAlive: () => true })).toEqual({ ok: false, pid: 10 });
  });

  it('takes over a stale lock', () => {
    acquireLock(file, { pid: 10 });
    const second = acquireLock(file, { pid: 11, isAlive: (p) => p !== 10 });
    expect(second.ok).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8')).pid).toBe(11);
  });

  it('release removes only its own lock', () => {
    const mine = acquireLock(file, { pid: 10 });
    if (!mine.ok) throw new Error('expected lock');
    writeFileSync(file, JSON.stringify({ pid: 11, startedAt: 1 })); // someone took over
    mine.release();
    expect(existsSync(file)).toBe(true);
  });

  it('release removes the lock, and a second release is harmless', () => {
    const mine = acquireLock(file, { pid: 10 });
    if (!mine.ok) throw new Error('expected lock');
    mine.release();
    expect(existsSync(file)).toBe(false);
    mine.release();
  });

  it('an unreadable lock is stale unless it was just created', () => {
    acquireLock(file, { pid: 10 });
    writeFileSync(file, 'x');
    expect(acquireLock(file, { pid: 11, now: () => Date.now() + 60_000 }).ok).toBe(true);
    writeFileSync(file, 'x');
    expect(acquireLock(file, { pid: 12 }).ok).toBe(false);
  });

  it('processAlive knows this process and not a gone one', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 22 + 12345)).toBe(false);
  });

  it('a stale lock taken over by two at once ends with exactly one owner (T9)', () => {
    acquireLock(file, { pid: 111 });
    let second: ReturnType<typeof acquireLock> | undefined;
    const first = acquireLock(file, {
      pid: 222,
      isAlive: (p) => {
        // while the first judges the stale lock, the second takes it over completely
        if (p === 111 && !second) second = acquireLock(file, { pid: 333, isAlive: () => false });
        return p === 333;
      },
    });
    expect(second?.ok).toBe(true);
    expect(first).toEqual({ ok: false, pid: 333 });
    expect(JSON.parse(readFileSync(file, 'utf8')).pid).toBe(333);
  });
});
