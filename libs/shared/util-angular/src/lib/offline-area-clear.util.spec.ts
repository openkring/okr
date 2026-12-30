import { beforeEach, describe, expect, it, vi } from 'vitest';

const isNativePlatform = vi.fn();
const readdir = vi.fn();
const rmdir = vi.fn();

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => isNativePlatform() } }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { LibraryNoCloud: 'LIBRARY_NO_CLOUD', Cache: 'CACHE' },
  Filesystem: { readdir: (o: unknown) => readdir(o), rmdir: (o: unknown) => rmdir(o) }
}));

import { clearOfflineAreasOfUser, clearSharedFiles } from './offline-area-clear.util';

describe('clearSharedFiles', () => {
  beforeEach(() => vi.clearAllMocks());

  it('removes the shared files on native, and a missing folder is no error', async () => {
    isNativePlatform.mockReturnValue(true);
    rmdir.mockRejectedValueOnce(new Error('missing'));
    await expect(clearSharedFiles()).resolves.toBeUndefined();
    expect(rmdir).toHaveBeenCalledWith({ path: 'shared-files', directory: 'CACHE', recursive: true });
  });

  it('does nothing off native', async () => {
    isNativePlatform.mockReturnValue(false);
    await clearSharedFiles();
    expect(rmdir).not.toHaveBeenCalled();
  });
});

describe('clearOfflineAreasOfUser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isNativePlatform.mockReturnValue(true);
    rmdir.mockResolvedValue(undefined);
  });

  it('removes offline/<t>/<uid> in every tenant and nothing else', async () => {
    readdir.mockResolvedValue({ files: [{ name: 'scs', type: 'directory' }, { name: 'bkg', type: 'directory' }] });
    await clearOfflineAreasOfUser('u1');
    expect(readdir).toHaveBeenCalledWith({ path: 'offline', directory: 'LIBRARY_NO_CLOUD' });
    expect(rmdir).toHaveBeenCalledTimes(2);
    expect(rmdir).toHaveBeenCalledWith({ path: 'offline/scs/u1', directory: 'LIBRARY_NO_CLOUD', recursive: true });
    expect(rmdir).toHaveBeenCalledWith({ path: 'offline/bkg/u1', directory: 'LIBRARY_NO_CLOUD', recursive: true });
  });

  it('does nothing off native', async () => {
    isNativePlatform.mockReturnValue(false);
    await clearOfflineAreasOfUser('u1');
    expect(readdir).not.toHaveBeenCalled();
    expect(rmdir).not.toHaveBeenCalled();
  });

  it('swallows a missing offline directory', async () => {
    readdir.mockRejectedValue(new Error('Directory does not exist'));
    await expect(clearOfflineAreasOfUser('u1')).resolves.toBeUndefined();
    expect(rmdir).not.toHaveBeenCalled();
  });

  it('keeps going when a tenant has no sub-directory for the user', async () => {
    readdir.mockResolvedValue({ files: [{ name: 'scs', type: 'directory' }, { name: 'bkg', type: 'directory' }] });
    rmdir.mockRejectedValueOnce(new Error('missing'));
    await expect(clearOfflineAreasOfUser('u1')).resolves.toBeUndefined();
    expect(rmdir).toHaveBeenCalledTimes(2);
  });
});
