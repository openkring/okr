import { ErrorHandler } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOOT_FAILURE_RELOAD_KEY, ChunkLoadErrorHandler, STALE_CHUNK_FORCE_KEY, STALE_CHUNK_RELOAD_KEY, describeNonError, forceBootRecovery, isStaleChunkError, recoverFromBootFailure, registerStaleChunkRecovery } from './chunk-load-error-handler';

describe('isStaleChunkError', () => {
  it('matches the per-browser dynamic-import failure messages', () => {
    expect(isStaleChunkError(new Error('error loading dynamically imported module: https://x/src-AB12.js'))).toBe(true);
    expect(isStaleChunkError(new Error('Failed to fetch dynamically imported module: https://x/src-AB12.js'))).toBe(true);
    expect(isStaleChunkError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError('error loading dynamically imported module')).toBe(true);
  });

  it('matches the MIME-type wording emitted when the SPA rewrite serves index.html (SCS-1A)', () => {
    // Safari/WebKit — the chunk request resolved to the index.html fallback (text/html).
    expect(isStaleChunkError(new Error("'text/html' is not a valid JavaScript MIME type."))).toBe(true);
    // Chrome/V8 — same failure, different wording.
    expect(
      isStaleChunkError(
        new Error(
          'Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of "text/html".',
        ),
      ),
    ).toBe(true);
  });

  it('matches the NG0750 of a @defer block without @error (SCS-RR)', () => {
    expect(isStaleChunkError(new Error('NG0750'))).toBe(true);
    expect(isStaleChunkError(new Error('NG0750: Loading dependencies for `@defer` block failed'))).toBe(true);
    expect(isStaleChunkError(new Error('NG0751'))).toBe(false);
  });

  it('ignores unrelated errors', () => {
    expect(isStaleChunkError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
    expect(isStaleChunkError(undefined)).toBe(false);
    expect(isStaleChunkError({})).toBe(false);
  });
});

describe('ChunkLoadErrorHandler', () => {
  const reload = vi.fn();
  let delegate: ErrorHandler;

  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    // jsdom's location.reload is a non-configurable no-op; swap it for a spy.
    Object.defineProperty(window, 'location', { value: { reload }, writable: true, configurable: true });
    delegate = { handleError: vi.fn() };
  });

  afterEach(() => vi.restoreAllMocks());

  it('reloads once on a stale-chunk error and does NOT forward it to the delegate', () => {
    const handler = new ChunkLoadErrorHandler(delegate);
    handler.handleError(new Error('error loading dynamically imported module: https://x/src-AB12.js'));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(delegate.handleError).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)).not.toBeNull();
  });

  it('escalates the repeat failure to a cache teardown instead of a second plain reload (SCS-1A)', async () => {
    const unregister = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistrations: vi.fn().mockResolvedValue([{ scope: 'https://app.test/', unregister }]) },
      configurable: true,
    });
    const cacheDelete = vi.fn().mockResolvedValue(true);
    Object.defineProperty(window, 'caches', {
      value: { keys: vi.fn().mockResolvedValue(['ngsw:1']), delete: cacheDelete },
      configurable: true,
    });

    const handler = new ChunkLoadErrorHandler(delegate);
    const err = new Error('Failed to fetch dynamically imported module: https://x/src-AB12.js');
    handler.handleError(err); // plain reload
    handler.handleError(err); // still missing → the client is pinned by ngsw

    expect(sessionStorage.getItem(STALE_CHUNK_FORCE_KEY)).not.toBeNull();
    // The teardown is async; the reload comes after the unregister/cache drops resolve.
    await vi.waitFor(() => expect(unregister).toHaveBeenCalledTimes(1));
    expect(cacheDelete).toHaveBeenCalledWith('ngsw:1');
    expect(reload).toHaveBeenCalledTimes(2);
    // We are recovering from it, so it is not a Sentry event.
    expect(delegate.handleError).not.toHaveBeenCalled();
  });

  it('forwards a failure that survived both the reload and the teardown', () => {
    sessionStorage.setItem(STALE_CHUNK_RELOAD_KEY, String(Date.now()));
    sessionStorage.setItem(STALE_CHUNK_FORCE_KEY, String(Date.now()));
    const handler = new ChunkLoadErrorHandler(delegate);
    const err = new Error('Failed to fetch dynamically imported module: https://x/src-AB12.js');
    handler.handleError(err);
    // Neither step helped → a genuinely broken deploy, which Sentry must see.
    expect(reload).not.toHaveBeenCalled();
    expect(delegate.handleError).toHaveBeenCalledTimes(1);
    expect(delegate.handleError).toHaveBeenCalledWith(err);
  });

  it('neither reloads nor drops the caches while offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const handler = new ChunkLoadErrorHandler(delegate);
    const err = new Error('NG0750');
    handler.handleError(err);
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)).toBeNull();
    expect(delegate.handleError).toHaveBeenCalledWith(err);
  });

  it('degrades to forwarding when sessionStorage access is denied', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    });
    const handler = new ChunkLoadErrorHandler(delegate);
    const err = new Error('Importing a module script failed.');
    handler.handleError(err);
    expect(reload).not.toHaveBeenCalled();
    expect(delegate.handleError).toHaveBeenCalledWith(err);
    spy.mockRestore();
  });

  it('forwards non-chunk errors to the delegate and never reloads', () => {
    const handler = new ChunkLoadErrorHandler(delegate);
    const err = new Error('boom');
    handler.handleError(err);
    expect(reload).not.toHaveBeenCalled();
    expect(delegate.handleError).toHaveBeenCalledWith(err);
  });

  it('wraps a non-Error value in a descriptive Error so Sentry does not file "Handled unknown error" (SCS-EJ)', () => {
    const handler = new ChunkLoadErrorHandler(delegate);
    const thrown = { code: 'x', email: 'someone@example.com' };
    handler.handleError(thrown);
    const forwarded = vi.mocked(delegate.handleError).mock.calls[0][0] as Error;
    expect(forwarded).toBeInstanceOf(Error);
    // Key names only — values never enter the free-text message, which Sentry does not scrub.
    expect(forwarded.message).toBe('Non-Error thrown: Object keys=[code,email]');
    expect(forwarded.message).not.toContain('someone@example.com');
    expect(forwarded.cause).toBe(thrown);
  });

  it('forwards strings and error-like objects unchanged', () => {
    const handler = new ChunkLoadErrorHandler(delegate);
    const errorLike = { name: 'FirebaseError', message: 'denied' };
    handler.handleError('plain');
    handler.handleError(errorLike);
    expect(delegate.handleError).toHaveBeenNthCalledWith(1, 'plain');
    expect(delegate.handleError).toHaveBeenNthCalledWith(2, errorLike);
  });
});

describe('describeNonError', () => {
  it('names primitives, null and undefined without their values', () => {
    expect(describeNonError(undefined)).toBe('undefined');
    expect(describeNonError(null)).toBe('null');
    expect(describeNonError(42)).toBe('number');
  });

  it('names the constructor and event type, and survives circular values', () => {
    expect(describeNonError(new Event('error'))).toBe('Event type=error keys=[isTrusted]');
    const circular: Record<string, unknown> = { a: 1 };
    circular['self'] = circular;
    expect(describeNonError(circular)).toBe('Object keys=[a,self]');
  });

  it('truncates a long key list and never includes values', () => {
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`key${i}`, 'secret-token']));
    const d = describeNonError(many);
    expect(d.length).toBeLessThan(330);
    expect(d).not.toContain('secret-token');
  });
});

describe('registerStaleChunkRecovery', () => {
  const reload = vi.fn();

  /** Dispatch an unhandledrejection-shaped event; jsdom does not synthesise one for us. */
  function rejectWith(reason: unknown): Event & { defaultPrevented: boolean } {
    const event = new Event('unhandledrejection', { cancelable: true });
    Object.defineProperty(event, 'reason', { value: reason });
    window.dispatchEvent(event);
    return event as Event & { defaultPrevented: boolean };
  }

  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    Object.defineProperty(window, 'location', { value: { reload }, writable: true, configurable: true });
  });

  afterEach(() => vi.restoreAllMocks());

  it('reloads on a stale-chunk rejection that never reached Angular ErrorHandler (SCS-1N)', () => {
    registerStaleChunkRecovery();
    const event = rejectWith(new Error('Failed to fetch dynamically imported module: https://x/src-AB12.js'));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves unrelated rejections alone', () => {
    registerStaleChunkRecovery();
    const event = rejectWith(new Error('boom'));
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('recoverFromBootFailure', () => {
  const reload = vi.fn();

  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    Object.defineProperty(window, 'location', { value: { reload }, writable: true, configurable: true });
  });

  afterEach(() => vi.restoreAllMocks());

  it('reloads once and stamps its own guard key', () => {
    expect(recoverFromBootFailure()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(BOOT_FAILURE_RELOAD_KEY)).not.toBeNull();
  });

  it('does not reload again within the guard window — the retry is the user\'s from there on', () => {
    recoverFromBootFailure();
    expect(recoverFromBootFailure()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('uses a guard key separate from the stale-chunk one, so a boot failure still gets its retry', () => {
    sessionStorage.setItem(STALE_CHUNK_RELOAD_KEY, String(Date.now()));
    expect(recoverFromBootFailure()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('degrades to no auto-retry when sessionStorage access throws (SCS-7N)', () => {
    // Chrome throws SecurityError on the property access itself when site data is blocked —
    // the very environment this recovery path exists for. It must not throw out of the screen.
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    });
    expect(recoverFromBootFailure()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('forceBootRecovery', () => {
  const reload = vi.fn();

  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    Object.defineProperty(window, 'location', { value: { reload }, writable: true, configurable: true });
  });

  afterEach(() => vi.restoreAllMocks());

  it('clears the guard, unregisters service workers, drops caches and reloads', async () => {
    sessionStorage.setItem(BOOT_FAILURE_RELOAD_KEY, String(Date.now()));
    const unregister = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistrations: vi.fn().mockResolvedValue([{ scope: 'https://app.test/', unregister }]) },
      configurable: true,
    });
    const cacheDelete = vi.fn().mockResolvedValue(true);
    Object.defineProperty(window, 'caches', {
      value: { keys: vi.fn().mockResolvedValue(['ngsw:1']), delete: cacheDelete },
      configurable: true,
    });

    await forceBootRecovery();

    expect(sessionStorage.getItem(BOOT_FAILURE_RELOAD_KEY)).toBeNull();
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(cacheDelete).toHaveBeenCalledWith('ngsw:1');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps the FCM worker, whose unregistering would revoke the push subscription', async () => {
    const ngswUnregister = vi.fn().mockResolvedValue(true);
    const fcmUnregister = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        getRegistrations: vi.fn().mockResolvedValue([
          { scope: 'https://app.test/', unregister: ngswUnregister },
          { scope: 'https://app.test/firebase-cloud-messaging-push-scope', unregister: fcmUnregister },
        ]),
      },
      configurable: true,
    });
    Object.defineProperty(window, 'caches', {
      value: { keys: vi.fn().mockResolvedValue([]), delete: vi.fn() },
      configurable: true,
    });

    await forceBootRecovery();

    expect(ngswUnregister).toHaveBeenCalledTimes(1);
    expect(fcmUnregister).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('still reloads when the storage APIs are unavailable or denied', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistrations: vi.fn().mockRejectedValue(new DOMException('denied', 'SecurityError')) },
      configurable: true,
    });
    Object.defineProperty(window, 'caches', {
      value: { keys: vi.fn().mockRejectedValue(new Error('denied')), delete: vi.fn() },
      configurable: true,
    });

    await forceBootRecovery();

    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('recoverFromStaleChunk while the page is leaving (KRING-H)', () => {
  const reload = vi.fn();

  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    Object.defineProperty(window, 'location', { value: { reload }, writable: true, configurable: true });
  });

  afterEach(() => {
    window.dispatchEvent(new Event('pageshow'));
    vi.restoreAllMocks();
  });

  it('does not reload for an import the departing page aborted, but reports it handled', async () => {
    const { recoverFromStaleChunk, isPageLeaving } = await import('./chunk-load-error-handler');
    window.dispatchEvent(new Event('beforeunload'));
    expect(isPageLeaving()).toBe(true);
    expect(recoverFromStaleChunk(new Error('Importing a module script failed.'))).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)).toBeNull();
  });

  it('recovers again after a bfcache restore (pageshow)', async () => {
    const { recoverFromStaleChunk, isPageLeaving } = await import('./chunk-load-error-handler');
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pageshow'));
    expect(isPageLeaving()).toBe(false);
    expect(recoverFromStaleChunk(new Error('Importing a module script failed.'))).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
