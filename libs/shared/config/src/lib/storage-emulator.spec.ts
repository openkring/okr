import { beforeEach, describe, expect, it, vi } from 'vitest';

const { usesEmulators, connectStorageEmulator, getStorage } = vi.hoisted(() => ({
  usesEmulators: vi.fn(() => false),
  connectStorageEmulator: vi.fn(),
  // one instance per bucket, as the SDK caches them per app and bucket
  getStorage: vi.fn((_app: unknown, url: string) => {
    const cache = (getStorage as unknown as { cache?: Map<string, object> });
    cache.cache ??= new Map();
    if (!cache.cache.has(url)) cache.cache.set(url, { url });
    return cache.cache.get(url);
  }),
}));

vi.mock('./firebase-app', () => ({ activeFirebaseApp: () => ({}), activeFirebaseUsesEmulators: usesEmulators }));
vi.mock('firebase/storage', () => ({ connectStorageEmulator, getStorage }));
vi.mock('firebase/auth', () => ({ getAuth: vi.fn() }));

import { getBkStorage, STORAGE_EMULATOR_PORT } from './storage';

describe('getBkStorage and the emulator', () => {
  beforeEach(() => connectStorageEmulator.mockClear());

  it('does not connect when the start does not use the emulators', async () => {
    usesEmulators.mockReturnValue(false);
    await getBkStorage();
    expect(connectStorageEmulator).not.toHaveBeenCalled();
  });

  it('connects each bucket once when it does', async () => {
    usesEmulators.mockReturnValue(true);
    const a = await getBkStorage();
    await getBkStorage();
    const b = await getBkStorage('private');
    expect(connectStorageEmulator.mock.calls).toEqual([
      [a, 'localhost', STORAGE_EMULATOR_PORT],
      [b, 'localhost', STORAGE_EMULATOR_PORT],
    ]);
  });
});
