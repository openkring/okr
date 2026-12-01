import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createLocalAdapter, type LocalAdapter, PathOutsideRootError } from './local-adapter';
import { osascriptArgs } from './macos';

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
  it.each(['../x', '/etc/passwd', 'a/../../x', '..'])('refuses %j', async (p) => {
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
