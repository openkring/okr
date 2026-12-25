import { InjectionToken } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';
import { chooseCacheMode, FIRESTORE, FIRESTORE_EMULATOR_PORT, FIRESTORE_MEMORY_CACHE_KEY, isFirestoreMemoryCacheRequested, isIos, isNativeIosShell, isSafari, isWebStorageAvailable, requestFirestoreMemoryCache } from './firestore';

describe('isSafari', () => {
  const originalNavigator = global.navigator;

  afterEach(() => {
    global.navigator = originalNavigator;
  });

  it('should return false if navigator is undefined (SSR)', () => {
    (global as unknown as Record<string, unknown>)['navigator'] = undefined;
    expect(isSafari()).toBe(false);
  });

  it('should return true for Safari user agent', () => {
    global.navigator = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/14.0 Safari/605.1.15' } as unknown as Navigator;
    expect(isSafari()).toBe(true);
  });

  it('should return false for Chrome user agent', () => {
    global.navigator = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36' } as unknown as Navigator;
    expect(isSafari()).toBe(false);
  });

  it('should return false for Chromium user agent', () => {
    global.navigator = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/91.0.4472.124 Safari/537.36' } as unknown as Navigator;
    expect(isSafari()).toBe(false);
  });

  it('should return false for Chrome on iOS (CriOS)', () => {
    global.navigator = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/116.0.5845.90 Mobile/15E148 Safari/604.1' } as unknown as Navigator;
    expect(isSafari()).toBe(false);
  });
});

describe('isIos', () => {
  const originalNavigator = global.navigator;
  const g = globalThis as unknown as Record<string, unknown>;
  // WKWebView of the native iOS app on an Apple Silicon Mac (KRING-W): desktop UA, no touch.
  const macWkWebViewUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const capacitor = (platform: string, native = true) => ({ isNativePlatform: () => native, getPlatform: () => platform });

  afterEach(() => {
    global.navigator = originalNavigator;
    delete g['Capacitor'];
  });

  it('is true for an iPhone user agent', () => {
    global.navigator = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15', maxTouchPoints: 5 } as unknown as Navigator;
    expect(isIos()).toBe(true);
  });

  it('is true for iPadOS posing as a Mac (touch points)', () => {
    global.navigator = { userAgent: macWkWebViewUa, maxTouchPoints: 5 } as unknown as Navigator;
    expect(isIos()).toBe(true);
  });

  it('is false for a desktop Mac browser', () => {
    global.navigator = { userAgent: macWkWebViewUa, maxTouchPoints: 0 } as unknown as Navigator;
    expect(isIos()).toBe(false);
  });

  it('is true for the native iOS app on a Mac', () => {
    global.navigator = { userAgent: macWkWebViewUa, maxTouchPoints: 0 } as unknown as Navigator;
    g['Capacitor'] = capacitor('ios');
    expect(isIos()).toBe(true);
  });

  it('is false for the native Android app', () => {
    global.navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36', maxTouchPoints: 5 } as unknown as Navigator;
    g['Capacitor'] = capacitor('android');
    expect(isIos()).toBe(false);
  });
});

describe('isNativeIosShell', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  afterEach(() => delete g['Capacitor']);

  it('is false without Capacitor', () => {
    expect(isNativeIosShell()).toBe(false);
  });

  it('is false for Capacitor on the web', () => {
    g['Capacitor'] = { isNativePlatform: () => false, getPlatform: () => 'web' };
    expect(isNativeIosShell()).toBe(false);
  });

  it('is true for the native iOS bridge', () => {
    g['Capacitor'] = { isNativePlatform: () => true, getPlatform: () => 'ios' };
    expect(isNativeIosShell()).toBe(true);
  });
});

describe('isWebStorageAvailable', () => {
  const originalWindow = (global as unknown as Record<string, unknown>)['window'];

  afterEach(() => {
    (global as unknown as Record<string, unknown>)['window'] = originalWindow;
  });

  const withWindow = (win: unknown) => {
    (global as unknown as Record<string, unknown>)['window'] = win;
  };

  it('should return false when window is undefined (SSR)', () => {
    withWindow(undefined);
    expect(isWebStorageAvailable()).toBe(false);
  });

  it('should return false when reading localStorage throws a SecurityError (SCS-7N)', () => {
    withWindow({
      indexedDB: {},
      get localStorage(): Storage {
        throw new DOMException("Failed to read the 'localStorage' property from 'Window'", 'SecurityError');
      },
    });
    expect(isWebStorageAvailable()).toBe(false);
  });

  it('should return false when writing to localStorage throws', () => {
    withWindow({
      indexedDB: {},
      localStorage: {
        setItem: () => { throw new DOMException('denied', 'SecurityError'); },
        removeItem: () => undefined,
      },
    });
    expect(isWebStorageAvailable()).toBe(false);
  });

  it('should return false when indexedDB is missing', () => {
    withWindow({ indexedDB: undefined, localStorage: { setItem: () => undefined, removeItem: () => undefined } });
    expect(isWebStorageAvailable()).toBe(false);
  });

  it('should return true when localStorage round-trips and indexedDB exists', () => {
    const store = new Map<string, string>();
    withWindow({
      indexedDB: {},
      localStorage: {
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
    expect(isWebStorageAvailable()).toBe(true);
    expect(store.size).toBe(0);
  });
});

describe('FIRESTORE InjectionToken', () => {
  it('should be defined', () => {
    expect(FIRESTORE).toBeDefined();
  });

  it('should be an instance of InjectionToken', () => {
    expect(FIRESTORE instanceof InjectionToken).toBe(true);
  });

  it('should have correct emulator port constant', () => {
    expect(FIRESTORE_EMULATOR_PORT).toBe(8080);
  });
});

describe('chooseCacheMode', () => {
  const base = { safari: false, firefox: false, ios: false, webStorage: true, nativePortal: false, memoryRequested: false };
  it('Chromium uses the persistent cache', () => expect(chooseCacheMode(base)).toBe('persistent'));
  it('iOS browser keeps the memory cache', () =>
    expect(chooseCacheMode({ ...base, ios: true, safari: true })).toBe('memory'));
  it('native iOS runtime build uses the persistent cache', () =>
    expect(chooseCacheMode({ ...base, ios: true, nativePortal: true })).toBe('persistent'));
  it('blocked web storage always falls back to memory', () =>
    expect(chooseCacheMode({ ...base, ios: true, nativePortal: true, webStorage: false })).toBe('memory'));
  it('a persistent cache that kept failing is replaced by memory, on the native portal too (KRING-W)', () => {
    expect(chooseCacheMode({ ...base, memoryRequested: true })).toBe('memory');
    expect(chooseCacheMode({ ...base, ios: true, nativePortal: true, memoryRequested: true })).toBe('memory');
  });
  it('Firefox keeps the memory cache', () => expect(chooseCacheMode({ ...base, firefox: true })).toBe('memory'));
});

describe('requestFirestoreMemoryCache', () => {
  afterEach(() => sessionStorage.removeItem(FIRESTORE_MEMORY_CACHE_KEY));

  it('is remembered for the rest of the session', () => {
    expect(isFirestoreMemoryCacheRequested()).toBe(false);
    requestFirestoreMemoryCache();
    expect(isFirestoreMemoryCacheRequested()).toBe(true);
  });
});
