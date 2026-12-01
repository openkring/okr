// apps/file-sync/src/auth/keychain-persistence.ts
//
// A Firebase Auth persistence that keeps the signed-in user in the macOS Keychain, so the session
// survives a restart of the program without storing the password (spec 1.190 §5.3).
//
// The SDK takes a persistence CLASS: `initializeAuth(app, { persistence })` instantiates it once and
// caches the instance per class (`_getInstance`), so every account needs its own class. The SDK
// writes the user under `firebase:authUser:<apiKey>:<appName>` (the user JSON, refresh token
// included) and reads it back on start; `auth.authStateReady()` then yields the restored
// `currentUser`. Proven by the Task 6 spike against the Auth emulator: sign in, exit, new process,
// `currentUser.uid` set, forced token refresh works, sign-out deletes the Keychain item.
//
// All keys of one account live in ONE Keychain item, as a JSON map. The SDK uses a single key in
// Node, but the map keeps the contract honest if it ever writes another.
import type { Persistence } from 'firebase/auth';

import { keychainDelete, keychainGet, keychainSet, KeychainUnavailableError } from '../keychain';

export interface SecretStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, secret: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export const keychainStore: SecretStore = {
  get: (account) => keychainGet(account),
  set: (account, secret) => keychainSet(account, secret),
  delete: (account) => keychainDelete(account),
};

type StoredMap = Record<string, unknown>;

/**
 * The persistence class for one Keychain account (`<tenantId>:<email>`).
 *
 * «No item» and a damaged item read as signed out. Any other Keychain failure (e.g. locked) is
 * reported to `onUnavailable` and rethrown: the SDK swallows errors while it restores the user at
 * start, so the caller records it (TenantSession.keychainError) to explain why nobody is signed in.
 */
export function keychainPersistence(
  account: string,
  store: SecretStore = keychainStore,
  onUnavailable: (error: KeychainUnavailableError) => void = () => undefined,
): Persistence {
  class KeychainPersistence {
    public static readonly type = 'LOCAL' as const;
    public readonly type = 'LOCAL' as const;

    private async read(): Promise<StoredMap> {
      let raw: string | undefined;
      try {
        raw = await store.get(account);
      } catch (error) {
        const unavailable = error instanceof KeychainUnavailableError ? error : new KeychainUnavailableError();
        onUnavailable(unavailable);
        throw unavailable;
      }
      if (!raw) return {};
      try {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as StoredMap) : {};
      } catch {
        // A damaged item means "not signed in"; the next login overwrites it.
        return {};
      }
    }

    public async _isAvailable(): Promise<boolean> {
      return true;
    }

    public async _set(key: string, value: unknown): Promise<void> {
      const map = await this.read();
      map[key] = value;
      await store.set(account, JSON.stringify(map));
    }

    public async _get(key: string): Promise<unknown> {
      const map = await this.read();
      return map[key] ?? null;
    }

    public async _remove(key: string): Promise<void> {
      const map = await this.read();
      if (!(key in map)) return;
      delete map[key];
      if (Object.keys(map).length === 0) await store.delete(account);
      else await store.set(account, JSON.stringify(map));
    }

    // One process per account: there is no other window or tab whose changes we would hear about.
    public _addListener(): void {
      return;
    }

    public _removeListener(): void {
      return;
    }
  }
  // The public `Persistence` type only exposes `type`; the SDK reads the internal members at runtime.
  return KeychainPersistence as unknown as Persistence;
}
