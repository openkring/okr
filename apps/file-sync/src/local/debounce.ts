// apps/file-sync/src/local/debounce.ts
//
// A file that an editor or a download is still writing must not be uploaded. The queue hands out a
// path only when its size and mtime have not changed for `stableMs` (spec 1.190, Review-Focus 2).
import { isIgnored } from './ignore';

/** Seconds a file must stay unchanged before it counts as finished (spec 1.190). */
export const STABLE_MS = 5000;

export type StatFn = (relPath: string) => Promise<{ size: number; mtimeMs: number } | undefined>;

interface Entry {
  /** The size and mtime seen at the last check; undefined until the first one. */
  size?: number;
  mtimeMs?: number;
  /** When the file was last seen to change (or first touched). */
  since: number;
}

export class StableFileQueue {
  private readonly entries = new Map<string, Entry>();
  /** When each path was last reported changed (kept for `stableMs`, also after the path vanished). */
  private readonly lastTouch = new Map<string, number>();

  public constructor(
    private readonly stableMs: number,
    private readonly stat: StatFn,
    private readonly now: () => number,
  ) {}

  /** Records that something happened to the path. Ignored paths never enter the queue. */
  public touch(relPath: string): void {
    if (isIgnored(relPath)) return;
    this.lastTouch.set(relPath, this.now());
    if (this.entries.has(relPath)) return;
    this.entries.set(relPath, { since: this.now() });
  }

  /**
   * Whether something at or below `dir` ('' = the whole root) was reported changed less than
   * `stableMs` ago: a save may be half-way (an editor's safe-save renames the original away).
   */
  public touchedRecently(dir: string): boolean {
    const now = this.now();
    for (const [relPath, at] of [...this.lastTouch]) {
      if (now - at >= this.stableMs) {
        this.lastTouch.delete(relPath);
        continue;
      }
      if (dir === '' || relPath === dir || relPath.startsWith(dir + '/')) return true;
    }
    return false;
  }

  /** The paths unchanged for `stableMs`, each handed out once; paths that vanished are dropped. */
  public async takeStable(): Promise<string[]> {
    const stable: string[] = [];
    const now = this.now();
    for (const [relPath, entry] of [...this.entries]) {
      const s = await this.stat(relPath);
      if (!s) {
        this.entries.delete(relPath);
        continue;
      }
      if (entry.size !== undefined && (entry.size !== s.size || entry.mtimeMs !== s.mtimeMs)) {
        entry.since = now;
      }
      entry.size = s.size;
      entry.mtimeMs = s.mtimeMs;
      if (now - entry.since >= this.stableMs && now - Math.min(s.mtimeMs, entry.since) >= this.stableMs) {
        this.entries.delete(relPath);
        stable.push(relPath);
      }
    }
    return stable;
  }
}
