import { guardSyncStore, SYNC_STORE_DB_METHODS } from './sync-store-guard.util';

function fakeStore() {
  const handlers: Record<string, ((e?: Error) => void)[]> = {};
  const backend = {
    clearDatabase: vi.fn(async () => undefined),
    destroy: vi.fn(async () => undefined),
  };
  const store: Record<string, unknown> & { backend: typeof backend; on: (ev: string, h: (e?: Error) => void) => void; emit: (ev: string, e?: Error) => void } = {
    backend,
    on: (ev, h) => { (handlers[ev] ??= []).push(h); },
    emit: (ev, e) => handlers[ev]?.forEach((h) => h(e)),
    save: () => 'idb',
    saveToDeviceBatches: () => 'idb',
  };
  return { store, backend };
}

const memory = Object.fromEntries(SYNC_STORE_DB_METHODS.map((m) => [m, () => 'memory']));

describe('guardSyncStore', () => {
  it('only closes the connection when the SDK clears the database outside a logout', async () => {
    const { store, backend } = fakeStore();
    const wipe = backend.clearDatabase;
    guardSyncStore(store, memory, () => false, vi.fn());
    await store.backend.clearDatabase();
    expect(wipe).not.toHaveBeenCalled();
    expect(backend.destroy).toHaveBeenCalledOnce();
  });

  it('deletes the database while a wipe is allowed (logout)', async () => {
    const { store, backend } = fakeStore();
    const wipe = backend.clearDatabase;
    guardSyncStore(store, memory, () => true, vi.fn());
    await store.backend.clearDatabase();
    expect(wipe).toHaveBeenCalledOnce();
    expect(backend.destroy).not.toHaveBeenCalled();
  });

  it('switches the database methods to memory on the first degrade and reports it once', () => {
    const { store } = fakeStore();
    const onLost = vi.fn();
    guardSyncStore(store, memory, () => false, onLost);
    expect((store['save'] as () => string)()).toBe('idb');
    const err = new Error('dead handle');
    store.emit('degraded', err);
    store.emit('degraded', err);
    expect((store['save'] as () => string)()).toBe('memory');
    expect((store['saveToDeviceBatches'] as () => string)()).toBe('memory');
    expect((store['removeUserProfiles'] as () => string)()).toBe('memory');
    expect(onLost).toHaveBeenCalledOnce();
    expect(onLost).toHaveBeenCalledWith('deleted-or-failed', err);
  });

  it('names a browser-closed connection as the cause', () => {
    const { store } = fakeStore();
    const onLost = vi.fn();
    guardSyncStore(store, memory, () => false, onLost);
    store.emit('closed');
    store.emit('degraded');
    expect(onLost).toHaveBeenCalledWith('closed-by-browser', undefined);
  });
});
