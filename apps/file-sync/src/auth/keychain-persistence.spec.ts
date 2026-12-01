import { describe, expect, it } from 'vitest';

import { KeychainUnavailableError } from '../keychain';
import { keychainPersistence, type SecretStore } from './keychain-persistence';

function memoryStore() {
  const items = new Map<string, string>();
  const store: SecretStore = {
    get: async (account) => items.get(account),
    set: async (account, secret) => {
      items.set(account, secret);
    },
    delete: async (account) => {
      items.delete(account);
    },
  };
  return { store, items };
}

type Instance = {
  type: string;
  _isAvailable(): Promise<boolean>;
  _set(key: string, value: unknown): Promise<void>;
  _get(key: string): Promise<unknown>;
  _remove(key: string): Promise<void>;
};

describe('keychainPersistence', () => {
  it('is a LOCAL persistence class the SDK can instantiate', async () => {
    const { store } = memoryStore();
    const Cls = keychainPersistence('scs:a@b.ch', store) as unknown as { type: string; new (): Instance };
    expect(Cls.type).toBe('LOCAL');
    const p = new Cls();
    expect(p.type).toBe('LOCAL');
    await expect(p._isAvailable()).resolves.toBe(true);
  });

  it('stores the user JSON in one Keychain item per account and reads it back', async () => {
    const { store, items } = memoryStore();
    const Cls = keychainPersistence('scs:a@b.ch', store) as unknown as new () => Instance;
    const user = { uid: 'u1', stsTokenManager: { refreshToken: 'r' } };
    await new Cls()._set('firebase:authUser:k:sync-scs', user);
    expect([...items.keys()]).toEqual(['scs:a@b.ch']);
    // a fresh instance (= a restarted process) reads it back
    const Cls2 = keychainPersistence('scs:a@b.ch', store) as unknown as new () => Instance;
    await expect(new Cls2()._get('firebase:authUser:k:sync-scs')).resolves.toEqual(user);
    await expect(new Cls2()._get('other')).resolves.toBeNull();
  });

  it('deletes the Keychain item when the last key is removed (sign-out)', async () => {
    const { store, items } = memoryStore();
    const Cls = keychainPersistence('scs:a@b.ch', store) as unknown as new () => Instance;
    const p = new Cls();
    await p._set('k1', { a: 1 });
    await p._set('k2', { b: 2 });
    await p._remove('k1');
    expect(items.has('scs:a@b.ch')).toBe(true);
    await p._remove('k2');
    expect(items.has('scs:a@b.ch')).toBe(false);
  });

  it('treats an unreadable item as empty instead of crashing the start', async () => {
    const { store, items } = memoryStore();
    items.set('scs:a@b.ch', 'not json');
    const Cls = keychainPersistence('scs:a@b.ch', store) as unknown as new () => Instance;
    await expect(new Cls()._get('k')).resolves.toBeNull();
  });

  it('surfaces a locked Keychain instead of appearing signed out, and reports it', async () => {
    const reported: unknown[] = [];
    const locked: SecretStore = {
      get: async () => {
        throw new KeychainUnavailableError(51);
      },
      set: async () => undefined,
      delete: async () => undefined,
    };
    const Cls = keychainPersistence('scs:a@b.ch', locked, (e) => reported.push(e)) as unknown as new () => Instance;
    await expect(new Cls()._get('k')).rejects.toBeInstanceOf(KeychainUnavailableError);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toBeInstanceOf(KeychainUnavailableError);
  });

  it('still reads a missing item as signed out without reporting anything', async () => {
    const reported: unknown[] = [];
    const { store } = memoryStore();
    const Cls = keychainPersistence('scs:a@b.ch', store, (e) => reported.push(e)) as unknown as new () => Instance;
    await expect(new Cls()._get('k')).resolves.toBeNull();
    expect(reported).toEqual([]);
  });

  it('gives each account its own class (the SDK caches instances per class)', () => {
    const { store } = memoryStore();
    expect(keychainPersistence('scs:a@b.ch', store)).not.toBe(keychainPersistence('bka:a@b.ch', store));
  });
});
