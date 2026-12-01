// apps/file-sync/src/local/local-adapter.ts
//
// The local side of the sync: the tree below `<root>/<tenantId>`. Every method that takes a path
// resolves it inside the tenant root and refuses anything that leaves it, also through symlinks.
import { createHash } from 'node:crypto';
import { createReadStream, promises as fsp, realpathSync, watch as fsWatch } from 'node:fs';
import path from 'node:path';

import type { LocalFile } from '@okr/content-file-sync-util';

import { isIgnored } from './ignore';
import { moveToTrash, notify, type OsascriptRunner, runOsascript } from './macos';

export interface LocalAdapter {
  /** Every file and folder below the root, with SHA-256 hashes; skips ignored paths and symlinks. */
  scan(): Promise<LocalFile[]>;
  /** Symlinks the last scan skipped (relative paths), so the CLI can report them. */
  skippedSymlinks(): string[];
  watch(onChange: (relPath: string) => void): () => void;
  rootExists(): Promise<boolean>;
  freeBytes(): Promise<number>;
  moveToTrash(relPath: string): Promise<void>;
  setReadOnly(relPath: string, readOnly: boolean): Promise<void>;
  notify(title: string, body: string): Promise<void>;
}

/** A path points outside the tenant root (`..`, absolute, or through a symlink). */
export class PathOutsideRootError extends Error {
  public constructor(public readonly relPath: string) {
    super(`Path outside the tenant root: ${JSON.stringify(relPath)}`);
    this.name = 'PathOutsideRootError';
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/** Resolves symlinks of the deepest existing ancestor of `target` and re-appends the missing rest. */
function realpathOfDeepestExisting(target: string): string {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(realpathSync(current), ...missing.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const parent = path.dirname(current);
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** Streams the file through SHA-256; never holds it in memory. Lowercase hex. */
export function hashFile(absPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(absPath)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

export interface LocalAdapterOptions {
  tenantRoot: string;
  /** Test seam for osascript. */
  osascript?: OsascriptRunner;
}

export function createLocalAdapter(options: LocalAdapterOptions): LocalAdapter {
  const root = path.resolve(options.tenantRoot);
  const run = options.osascript ?? runOsascript;
  let skipped: string[] = [];

  /** The absolute path of a relative one, or PathOutsideRootError. */
  const contain = (relPath: string): string => {
    const abs = path.resolve(root, relPath);
    if (!isInside(root, abs)) throw new PathOutsideRootError(relPath);
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      return abs; // the root is missing, so nothing below it can be a symlink
    }
    if (!isInside(realRoot, realpathOfDeepestExisting(abs))) throw new PathOutsideRootError(relPath);
    return abs;
  };

  const walk = async (dir: string, rel: string, out: LocalFile[]): Promise<void> => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (isIgnored(relPath)) continue;
      const abs = path.join(dir, entry.name);
      const st = await fsp.lstat(abs);
      if (st.isSymbolicLink()) {
        skipped.push(relPath);
      } else if (st.isDirectory()) {
        out.push({ relPath, hash: '', mtimeMs: st.mtimeMs, size: 0, isDir: true });
        await walk(abs, relPath, out);
      } else if (st.isFile()) {
        out.push({ relPath, hash: await hashFile(abs), mtimeMs: st.mtimeMs, size: st.size, isDir: false });
      }
    }
  };

  return {
    async scan() {
      skipped = [];
      const out: LocalFile[] = [];
      await walk(root, '', out);
      return out;
    },
    skippedSymlinks: () => [...skipped],
    watch(onChange) {
      const watcher = fsWatch(root, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const relPath = filename.toString().split(path.sep).join('/');
        if (!isIgnored(relPath)) onChange(relPath);
      });
      return () => watcher.close();
    },
    async rootExists() {
      try {
        return (await fsp.stat(root)).isDirectory();
      } catch {
        return false;
      }
    },
    async freeBytes() {
      const s = await fsp.statfs(realpathOfDeepestExisting(root));
      return s.bavail * s.bsize;
    },
    async moveToTrash(relPath) {
      await moveToTrash(contain(relPath), run);
    },
    async setReadOnly(relPath, readOnly) {
      const abs = contain(relPath);
      const { mode } = await fsp.stat(abs);
      await fsp.chmod(abs, readOnly ? mode & ~0o222 : mode | 0o200);
    },
    notify: (title, body) => notify(title, body, run),
  };
}
