// apps/file-sync/src/lock.ts
//
// One instance per macOS user: `file-sync run` and `file-sync repair` both take
// `~/Library/Application Support/Kring/file-sync.lock`, created with O_EXCL and holding
// `{pid, startedAt}`. A lock whose process is gone is stale and is taken over.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { expandHome } from './config';

export function lockPath(configPath: string, home = homedir()): string {
  return join(dirname(expandHome(configPath, home)), 'file-sync.lock');
}

export type LockResult = { ok: true; release(): void } | { ok: false; pid: number };

export interface LockOptions {
  pid?: number;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
}

/** ESRCH = no such process; EPERM = it exists but belongs to someone else. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** A lock file younger than this with unreadable content is still being written by its owner. */
const WRITING_GRACE_MS = 5000;

export function acquireLock(file: string, options: LockOptions = {}): LockResult {
  const pid = options.pid ?? process.pid;
  const now = options.now ?? Date.now;
  const isAlive = options.isAlive ?? processAlive;

  mkdirSync(dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid, startedAt: now() }));
      } finally {
        closeSync(fd);
      }
      let released = false;
      return {
        ok: true,
        release() {
          if (released) return;
          released = true;
          try {
            // only our own lock: a take-over by someone else must survive
            if ((JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }).pid === pid) rmSync(file, { force: true });
          } catch {
            // already gone
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    let holder: number | undefined;
    try {
      const parsed = (JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }).pid;
      if (typeof parsed === 'number') holder = parsed;
    } catch {
      // unreadable: judged below
    }
    if (holder === undefined) {
      let young = false;
      try {
        young = now() - statSync(file).mtimeMs < WRITING_GRACE_MS;
      } catch {
        // vanished meanwhile: try again
      }
      if (young) return { ok: false, pid: 0 };
    } else if (isAlive(holder)) {
      return { ok: false, pid: holder };
    }
    rmSync(file, { force: true }); // stale
  }
  return { ok: false, pid: 0 };
}
