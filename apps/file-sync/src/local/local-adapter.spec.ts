import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createLocalAdapter, type LocalAdapter, PathOutsideRootError } from './local-adapter';
import { OsascriptError, osascriptArgs, TrashFailedError } from './macos';

let base: string;
let root: string;
let outside: string;
let calls: string[][];
let adapter: LocalAdapter;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'file-sync-local-'));
  root = path.join(base, 'tenant');
  outside = path.join(base, 'outside');
  mkdirSync(root);
  mkdirSync(outside);
  calls = [];
  adapter = createLocalAdapter({ tenantRoot: root, osascript: async (args) => void calls.push(args) });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('scan', () => {
  it('lists files and folders with SHA-256, skips ignored paths, state dir and symlinks', async () => {
    mkdirSync(path.join(root, 'Vorstand'));
    mkdirSync(path.join(root, '.file-sync'));
    writeFileSync(path.join(root, 'Vorstand', 'a.txt'), 'hello');
    writeFileSync(path.join(root, '.DS_Store'), 'x');
    writeFileSync(path.join(root, '~$a.docx'), 'x');
    writeFileSync(path.join(root, '.file-sync', 'state.json'), '{}');
    symlinkSync(outside, path.join(root, 'link'));
    const files = await adapter.scan();
    expect(files.map((f) => f.relPath).sort()).toEqual(['Vorstand', 'Vorstand/a.txt']);
    const file = files.find((f) => f.relPath === 'Vorstand/a.txt');
    expect(file).toMatchObject({ hash: createHash('sha256').update('hello').digest('hex'), size: 5, isDir: false });
    expect(files.find((f) => f.relPath === 'Vorstand')).toMatchObject({ isDir: true, hash: '' });
    expect(adapter.skippedSymlinks()).toEqual(['link']);
  });
});

describe('path containment', () => {
  it.each(['../x', '/etc/passwd', 'a/../../x', '..', '', '.', 'a/..', '.file-sync', '.file-sync/state.json', '.FILE-SYNC'])('refuses %j', async (p) => {
    await expect(adapter.moveToTrash(p)).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(adapter.setReadOnly(p, true)).rejects.toBeInstanceOf(PathOutsideRootError);
    expect(calls).toEqual([]);
  });

  it('refuses a path through a symlink that points outside the root', async () => {
    writeFileSync(path.join(outside, 'secret.txt'), 's');
    symlinkSync(outside, path.join(root, 'link'));
    await expect(adapter.moveToTrash('link/secret.txt')).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(adapter.setReadOnly('link/secret.txt', true)).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(adapter.moveToTrash('link/new/file.txt')).rejects.toBeInstanceOf(PathOutsideRootError);
    expect(calls).toEqual([]);
  });

  it('accepts a normal path and hands the absolute path as its own argument', async () => {
    writeFileSync(path.join(root, 'a b; "x".txt'), 'x');
    await adapter.moveToTrash('a b; "x".txt');
    expect(calls).toEqual([osascriptArgs.trash(path.join(root, 'a b; "x".txt'))]);
    expect(calls[0].slice(0, -1).join(' ')).not.toContain('a b');
    expect(calls[0].slice(0, -1)).toContain('set theFile to POSIX file (item 1 of argv)');
  });
});

describe('resolve / statePath', () => {
  it('resolve applies the same containment as every other method', () => {
    expect(adapter.resolve('Vorstand/a.txt')).toBe(path.join(root, 'Vorstand', 'a.txt'));
    for (const p of ['../x', '/etc/passwd', '', '.', '.file-sync/state.json']) expect(() => adapter.resolve(p)).toThrow(PathOutsideRootError);
  });

  it('statePath stays inside .file-sync, also through a symlink', () => {
    expect(adapter.statePath('state.json')).toBe(path.join(root, '.file-sync', 'state.json'));
    expect(adapter.statePath('tmp/x')).toBe(path.join(root, '.file-sync', 'tmp', 'x'));
    for (const p of ['', '.', '..', '../a.txt', '/etc/passwd', 'tmp/../../a.txt']) expect(() => adapter.statePath(p)).toThrow(PathOutsideRootError);
    symlinkSync(outside, path.join(root, '.file-sync'));
    expect(() => adapter.statePath('state.json')).toThrow(PathOutsideRootError);
  });
});

describe('macOS helpers', () => {
  it('passes the notification text as arguments, not inside the script', async () => {
    await adapter.notify('Titel "x"', 'Text; do shell script "rm -rf ~"');
    expect(calls[0].slice(-2)).toEqual(['Titel "x"', 'Text; do shell script "rm -rf ~"']);
    expect(calls[0].slice(0, -2).join(' ')).not.toContain('rm -rf');
  });

  it('toggles the write bits', async () => {
    const f = path.join(root, 'ro.txt');
    writeFileSync(f, 'x');
    await adapter.setReadOnly('ro.txt', true);
    expect(statSync(f).mode & 0o222).toBe(0);
    await adapter.setReadOnly('ro.txt', false);
    expect(statSync(f).mode & 0o200).toBe(0o200);
  });
});

describe('root', () => {
  it('reports the root and free space', async () => {
    expect(await adapter.rootExists()).toBe(true);
    expect(await adapter.freeBytes()).toBeGreaterThan(0);
    rmSync(root, { recursive: true });
    expect(await adapter.rootExists()).toBe(false);
  });
});

describe('moveToTrash', () => {
  it('is a no-op for a path that no longer exists', async () => {
    await adapter.moveToTrash('gone.txt');
    expect(calls).toEqual([]);
  });

  it('trashes a directory path', async () => {
    mkdirSync(path.join(root, 'dir'));
    await adapter.moveToTrash('dir');
    expect(calls).toEqual([osascriptArgs.trash(path.join(root, 'dir'))]);
  });

  it('puts -- before the positional arguments', () => {
    expect(osascriptArgs.trash('/x').slice(-2)).toEqual(['--', '/x']);
    expect(osascriptArgs.notify('t', 'b').slice(-3)).toEqual(['--', 't', 'b']);
  });

  it('wraps an osascript failure in TrashFailedError with the stderr', async () => {
    writeFileSync(path.join(root, 'a.txt'), 'x');
    const failing = createLocalAdapter({
      tenantRoot: root,
      osascript: async () => {
        throw new OsascriptError('osascript failed', 'Finder got an error');
      },
    });
    const error = await failing.moveToTrash('a.txt').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TrashFailedError);
    expect((error as TrashFailedError).stderr).toBe('Finder got an error');
  });
});

describe('scan failures', () => {
  it('collects an unreadable folder and keeps scanning', async () => {
    mkdirSync(path.join(root, 'locked'));
    writeFileSync(path.join(root, 'locked', 'x.txt'), 'x');
    writeFileSync(path.join(root, 'ok.txt'), 'x');
    chmodSync(path.join(root, 'locked'), 0o000);
    try {
      const files = await adapter.scan();
      expect(files.map((f) => f.relPath).sort()).toEqual(['locked', 'ok.txt']);
      expect(adapter.unreadable()).toEqual(['locked']);
    } finally {
      chmodSync(path.join(root, 'locked'), 0o755);
    }
  });

  it('collects an unreadable file', async () => {
    writeFileSync(path.join(root, 'secret.txt'), 'x');
    chmodSync(path.join(root, 'secret.txt'), 0o000);
    const files = await adapter.scan();
    expect(files).toEqual([]);
    expect(adapter.unreadable()).toEqual(['secret.txt']);
  });

  it('skips a file that vanishes mid-scan without listing it', async () => {
    const f = path.join(root, 'vanish.txt');
    writeFileSync(f, 'x');
    const hashing = adapter.scan();
    rmSync(f);
    await hashing;
    expect(adapter.unreadable()).toEqual([]);
  });

  it('still rejects when the root itself cannot be read', async () => {
    rmSync(root, { recursive: true });
    await expect(adapter.scan()).rejects.toThrow();
  });
});

describe('watch', () => {
  it('reports a missing root through onError instead of throwing', () => {
    rmSync(root, { recursive: true });
    const errors: Error[] = [];
    const stop = adapter.watch(() => undefined, (e) => errors.push(e));
    expect(errors).toHaveLength(1);
    expect(() => stop()).not.toThrow();
  });

  it('reports changes of a live root', async () => {
    const seen: string[] = [];
    const stop = adapter.watch((p) => seen.push(p), () => undefined);
    await new Promise((r) => setTimeout(r, 100));
    writeFileSync(path.join(root, 'new.txt'), 'x');
    for (let i = 0; i < 40 && !seen.includes('new.txt'); i++) await new Promise((r) => setTimeout(r, 50));
    stop();
    expect(seen).toContain('new.txt');
  });
});

describe('scan cache (I5) and packages (I6)', () => {
  it('reuses the hash of a file whose size, mtime and inode are unchanged', async () => {
    const hashed: string[] = [];
    const counting = createLocalAdapter({
      tenantRoot: root,
      osascript: async () => undefined,
      hash: async (abs) => {
        hashed.push(path.relative(root, abs));
        return 'h-' + path.basename(abs);
      },
    });
    writeFileSync(path.join(root, 'a.txt'), 'a');
    writeFileSync(path.join(root, 'b.txt'), 'b');
    const first = await counting.scan();
    expect(hashed.sort()).toEqual(['a.txt', 'b.txt']);
    hashed.length = 0;
    writeFileSync(path.join(root, 'b.txt'), 'bb');
    const second = await counting.scan(first);
    expect(hashed).toEqual(['b.txt']);
    expect(second.find((f) => f.relPath === 'a.txt')?.hash).toBe('h-a.txt');
  });

  it('treats a package directory (.rtfd, any case) as present but unknown, never as a folder', async () => {
    mkdirSync(path.join(root, 'Notiz.RTFD'));
    writeFileSync(path.join(root, 'Notiz.RTFD', 'TXT.rtf'), 'x');
    mkdirSync(path.join(root, 'Ordner'));
    const files = await adapter.scan();
    expect(files.map((f) => f.relPath)).toEqual(['Ordner']);
    expect(adapter.packages()).toEqual(['Notiz.RTFD']);
  });
});
