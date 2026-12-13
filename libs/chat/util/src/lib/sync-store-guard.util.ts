/**
 * Keeps one tab's broken Matrix sync cache from breaking the others.
 *
 * matrix-js-sdk's IndexedDBStore loses its database handle when another tab deletes or upgrades
 * `okr-matrix` (`onversionchange`) or when the browser closes the connection (`onclose`). It never
 * reconnects. Every later write (the sync save runs every 5 minutes) then throws "Cannot read
 * properties of undefined (reading 'transaction')", and on each failure the SDK:
 * - logs "IndexedDBStore failure, degrading to MemoryStore" — again on every save;
 * - calls `backend.clearDatabase()`, i.e. `indexedDB.deleteDatabase('okr-matrix')`, which fires
 *   `onversionchange` in every other tab holding the cache, so those break too. While any broken
 *   tab stays open it keeps deleting the cache of the others.
 * Some store methods (to-device queue, MSC4429 user profiles) bypass the SDK's degrade wrapper and
 * keep throwing on the dead handle.
 *
 * The guard:
 * - lets `clearDatabase()` delete the database only when `canWipe()` (logout); otherwise it just
 *   closes this tab's connection and leaves the shared cache to the other tabs;
 * - on the first `degraded` event, switches the methods that touch the database directly to the
 *   in-memory implementations, so this tab runs on memory until the next reload (which reopens
 *   the cache) instead of failing every 5 minutes.
 */

/** The parts of matrix-js-sdk's IndexedDBStore the guard touches (kept structural: no SDK import). */
export interface GuardableSyncStore {
  readonly backend: { clearDatabase(): Promise<void>; destroy(): Promise<void> };
  on(event: 'degraded' | 'closed', handler: (error?: Error) => void): void;
}

/** Why the cache was lost: the browser closed the connection, or the database went away (another tab, a failed write). */
export type SyncStoreLossCause = 'closed-by-browser' | 'deleted-or-failed';

/** IndexedDBStore methods that reach the database and are switched to memory after a loss. */
export const SYNC_STORE_DB_METHODS = [
  'save',
  'saveToDeviceBatches',
  'getOldestToDeviceBatch',
  'removeToDeviceBatch',
  'getUserProfile',
  'storeUserProfiles',
  'removeUserProfiles',
] as const;

/**
 * @param store the IndexedDBStore, before `startup()`
 * @param memoryImpl the in-memory implementations (`MemoryStore.prototype`); IndexedDBStore extends MemoryStore, so they run on the store's own state
 * @param canWipe true only while the app deliberately wipes the cache (logout)
 * @param onLost called once, when the store degrades
 */
export function guardSyncStore(
  store: GuardableSyncStore,
  memoryImpl: object,
  canWipe: () => boolean,
  onLost: (cause: SyncStoreLossCause, error?: Error) => void,
): void {
  const backend = store.backend;
  const wipe = backend.clearDatabase.bind(backend);
  backend.clearDatabase = async () => {
    if (canWipe()) return wipe();
    await backend.destroy(); // close only: the cache belongs to every tab of this user
  };

  let closedByBrowser = false;
  let lost = false;
  store.on('closed', () => { closedByBrowser = true; });
  store.on('degraded', (error?: Error) => {
    if (lost) return;
    lost = true;
    const target = store as unknown as Record<string, unknown>;
    const source = memoryImpl as Record<string, unknown>;
    for (const name of SYNC_STORE_DB_METHODS) {
      if (typeof source[name] === 'function') target[name] = source[name];
    }
    onLost(closedByBrowser ? 'closed-by-browser' : 'deleted-or-failed', error);
  });
}
