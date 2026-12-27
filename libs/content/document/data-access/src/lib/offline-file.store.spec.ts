import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Behaves like the iOS plugin 8.1.4: downloadFile() writes to Documents for every directory but CACHE and LIBRARY. */
const fs = vi.hoisted(() => {
  const files = new Map<string, number>();
  const dirs = new Set<string>();
  const parent = (key: string): string => key.slice(0, key.lastIndexOf('/'));
  const take = (key: string): number => {
    const size = files.get(key);
    if (size === undefined) throw new Error(`fileNotFound ${key}`);
    files.delete(key);
    return size;
  };
  return {
    files, dirs,
    platform: 'ios',
    downloadFile: async (o: { path: string; directory: string }) => {
      files.set(`${['CACHE', 'LIBRARY'].includes(o.directory) ? o.directory : 'DOCUMENTS'}/${o.path}`, 123);
    },
    mkdir: async (o: { path: string; directory: string }) => {
      const key = `${o.directory}/${o.path}`;
      if (dirs.has(key)) throw new Error('alreadyExists');
      dirs.add(key);
    },
    deleteFile: async (o: { path: string; directory: string }) => { take(`${o.directory}/${o.path}`); },
    rename: async (o: { from: string; to: string; directory: string; toDirectory: string }) => {
      const to = `${o.toDirectory}/${o.to}`;
      if (!dirs.has(parent(to))) throw new Error('missingParentFolder');
      files.set(to, take(`${o.directory}/${o.from}`));
    },
    stat: async (o: { path: string; directory: string }) => ({ size: files.get(`${o.directory}/${o.path}`) }),
    rmdir: vi.fn(async () => undefined),
  };
});

vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => fs.platform } }));
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: fs,
  Directory: { Cache: 'CACHE', Documents: 'DOCUMENTS', LibraryNoCloud: 'LIBRARY_NO_CLOUD' },
}));

import { CapacitorOfflineFileStore, removeMisplacedDownloads } from './offline-file.store';

describe('CapacitorOfflineFileStore.download', () => {
  beforeEach(() => {
    fs.files.clear();
    fs.dirs.clear();
    fs.rmdir.mockClear();
    fs.platform = 'ios';
  });

  it('stores the file in LibraryNoCloud and leaves nothing anywhere else', async () => {
    const store = new CapacitorOfflineFileStore();
    expect(await store.download('https://x/a.webp', 'offline/bkg/u1', 'pages/a.webp')).toBe(123);
    expect([...fs.files.keys()]).toEqual(['LIBRARY_NO_CLOUD/offline/bkg/u1/pages/a.webp']);
  });

  it('replaces a file and stores a second one in the same directory', async () => {
    const store = new CapacitorOfflineFileStore();
    await store.download('https://x/a.webp', 'offline/bkg/u1', 'pages/a.webp');
    await store.download('https://x/a.webp', 'offline/bkg/u1', 'pages/a.webp');
    await store.download('https://x/b.webp', 'offline/bkg/u1', 'pages/b.webp');
    expect(fs.files.size).toBe(2);
  });
});

describe('removeMisplacedDownloads', () => {
  it('removes the old offline directory from Documents on iOS only', async () => {
    fs.rmdir.mockClear();
    fs.platform = 'android';
    await removeMisplacedDownloads();
    expect(fs.rmdir).not.toHaveBeenCalled();
    fs.platform = 'ios';
    await removeMisplacedDownloads();
    expect(fs.rmdir).toHaveBeenCalledWith({ path: 'offline', directory: 'DOCUMENTS', recursive: true });
  });
});
