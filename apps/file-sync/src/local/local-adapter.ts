// apps/file-sync/src/local/local-adapter.ts
//
// The local side of the sync: the tree below `<root>/<tenantId>`. Every method that takes a path
// resolves it inside the tenant root and refuses anything that leaves it, also through symlinks.
import { createHash } from 'node:crypto';
import { createReadStream, promises as fsp, realpathSync, watch as fsWatch } from 'node:fs';
import path from 'node:path';

import type { LocalFile } from '@okr/content-file-sync-util';

import { isIgnored, STATE_DIR } from './ignore';
import { moveToTrash, notify, type OsascriptRunner, runOsascript } from './macos';

export interface LocalAdapter {
  /**
   * Every file and folder below the root, with SHA-256 hashes; skips ignored paths, symlinks and
   * macOS packages. A file whose size, mtime and inode match its entry in `cache` (the previous
   * scan) keeps that hash and is not read again.
   */
  scan(cache?: readonly LocalFile[]): Promise<LocalFile[]>;
  /** Symlinks the last scan skipped (relative paths), so the CLI can report them. */
  skippedSymlinks(): string[];
  /**
   * Entries the last scan could not read (permission denied, I/O error). Callers must treat them as
   * present-but-unknown, never as deleted. Entries that vanished mid-scan are not listed.
   */
  unreadable(): string[];
  /**
   * macOS package directories (`.rtfd`, `.pages`, `.app` …) the last scan found: one document to
   * the Finder, so neither a folder nor a file here. Present-but-unknown, like `unreadable()`.
   */
  packages(): string[];
  watch(onChange: (relPath: string) => void, onError?: (error: Error) => void): () => void;
  rootExists(): Promise<boolean>;
  freeBytes(): Promise<number>;
  moveToTrash(relPath: string): Promise<void>;
  setReadOnly(relPath: string, readOnly: boolean): Promise<void>;
  notify(title: string, body: string): Promise<void>;
  /**
   * The absolute path of `relPath` below the root, after the same containment check every method
   * makes (PathOutsideRootError). For the engine's own file operations (rename, copy, mkdir).
   */
  resolve(relPath: string): string;
  /** The absolute path of `name` inside the program's own `.file-sync/` directory, contained likewise. */
  statePath(name: string): string;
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
  /** Test seam for hashing a file (default `hashFile`). */
  hash?: (absPath: string) => Promise<string>;
}

/** Directory extensions macOS shows as one document (a package); compared lower-case. */
export const PACKAGE_EXTENSIONS = ['.rtfd', '.pages', '.key', '.numbers', '.app', '.bundle', '.photoslibrary', '.fcpbundle', '.logicx'];

/** Whether a directory named `name` is a macOS package. */
export function isPackageName(name: string): boolean {
  const lower = name.normalize('NFC').toLowerCase();
  return PACKAGE_EXTENSIONS.some((ext) => lower.endsWith(ext) && lower.length > ext.length);
}

export function createLocalAdapter(options: LocalAdapterOptions): LocalAdapter {
  const root = path.resolve(options.tenantRoot);
  const run = options.osascript ?? runOsascript;
  const hash = options.hash ?? hashFile;
  let skipped: string[] = [];
  let unread: string[] = [];
  let pkgs: string[] = [];
  let cached = new Map<string, LocalFile>();

  /** The absolute path of a relative one, or PathOutsideRootError. */
  const contain = (relPath: string): string => {
    const abs = path.resolve(root, relPath);
    if (!isInside(root, abs) || abs === root) throw new PathOutsideRootError(relPath);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (isIgnored(rel)) throw new PathOutsideRootError(relPath);
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      return abs; // the root is missing, so nothing below it can be a symlink
    }
    if (!isInside(realRoot, realpathOfDeepestExisting(abs))) throw new PathOutsideRootError(relPath);
    return abs;
  };

  /** Inside `.file-sync/` (never the directory itself), also after resolving symlinks. */
  const containState = (name: string): string => {
    const stateDir = path.join(root, STATE_DIR);
    const abs = path.resolve(stateDir, name);
    if (!name || path.isAbsolute(name) || !isInside(stateDir, abs) || abs === stateDir) throw new PathOutsideRootError(`${STATE_DIR}/${name}`);
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      return abs;
    }
    if (!isInside(path.join(realRoot, STATE_DIR), realpathOfDeepestExisting(abs))) throw new PathOutsideRootError(`${STATE_DIR}/${name}`);
    return abs;
  };

  /** Vanished mid-scan: skip silently. Anything else: skip and remember as unreadable. */
  const noteFailure = (error: unknown, relPath: string): void => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unread.push(relPath);
  };

  const walk = async (dir: string, rel: string, out: LocalFile[], isRoot: boolean): Promise<void> => {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (isRoot) throw error;
      noteFailure(error, rel);
      return;
    }
    for (const entry of entries) {
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (isIgnored(relPath)) continue;
      const abs = path.join(dir, entry.name);
      try {
        const st = await fsp.lstat(abs);
        if (st.isSymbolicLink()) {
          skipped.push(relPath);
        } else if (st.isDirectory() && isPackageName(entry.name)) {
          pkgs.push(relPath);
        } else if (st.isDirectory()) {
          out.push({ relPath, hash: '', mtimeMs: st.mtimeMs, size: 0, isDir: true });
          await walk(abs, relPath, out, false);
        } else if (st.isFile()) {
          const before = cached.get(relPath);
          const same = before && !before.isDir && before.hash !== '' && before.size === st.size && before.mtimeMs === st.mtimeMs && before.ino === st.ino;
          out.push({ relPath, hash: same ? before.hash : await hash(abs), mtimeMs: st.mtimeMs, size: st.size, isDir: false, ino: st.ino });
        }
      } catch (error) {
        noteFailure(error, relPath);
      }
    }
  };

  return {
    async scan(cache) {
      skipped = [];
      unread = [];
      pkgs = [];
      cached = new Map((cache ?? []).map((l) => [l.relPath, l]));
      const out: LocalFile[] = [];
      try {
        await walk(root, '', out, true);
      } finally {
        cached = new Map();
      }
      return out;
    },
    skippedSymlinks: () => [...skipped],
    unreadable: () => [...unread],
    packages: () => [...pkgs],
    watch(onChange, onError) {
      const fail = (error: unknown) => onError?.(error instanceof Error ? error : new Error(String(error)));
      try {
        const watcher = fsWatch(root, { recursive: true }, (_event, filename) => {
          if (!filename) return;
          const relPath = filename.toString().split(path.sep).join('/');
          if (!isIgnored(relPath)) onChange(relPath);
        });
        watcher.on('error', fail);
        return () => watcher.close();
      } catch (error) {
        fail(error);
        return () => undefined;
      }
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
      const abs = contain(relPath);
      try {
        await fsp.lstat(abs);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; // already gone: deleting is idempotent
        throw error;
      }
      await moveToTrash(abs, run);
    },
    async setReadOnly(relPath, readOnly) {
      const abs = contain(relPath);
      const { mode } = await fsp.stat(abs);
      await fsp.chmod(abs, readOnly ? mode & ~0o222 : mode | 0o200);
    },
    notify: (title, body) => notify(title, body, run),
    resolve: contain,
    statePath: containState,
  };
}
