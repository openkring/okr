import { activeFirebaseApp } from './firebase-app';
import { inject, InjectionToken } from "@angular/core";
import {
  connectFirestoreEmulator,
  EmulatorMockTokenOptions,
  Firestore,
  initializeFirestore,
  memoryLocalCache,
  memoryLruGarbageCollector,
  persistentLocalCache,
  persistentMultipleTabManager,
} from "firebase/firestore";
import { ENV } from "./env";
import { registerFirestoreTabRecovery } from "./firestore-tab-recovery";

export const FIRESTORE_EMULATOR_PORT = 8080;
let isFirestoreInitialized = false;

export type FirestoreCacheMode = 'persistent-multi-tab' | 'memory-fallback';
let activeCacheMode: FirestoreCacheMode | undefined;

/** The cache this page's Firestore runs on; undefined until Firestore was created. */
export function firestoreCacheMode(): FirestoreCacheMode | undefined {
  return activeCacheMode;
}

/** sessionStorage flag: the persistent cache keeps failing, start on the memory cache instead. */
export const FIRESTORE_MEMORY_CACHE_KEY = 'okr-firestore-memory-cache';

/**
 * Make every further start of this browser session use the memory cache (KRING-W). Called by the queue
 * recovery when a reload onto the persistent cache failed again. sessionStorage on purpose: it survives
 * the reload but not a full restart of the app, which gets the persistent cache (and any writes still
 * waiting in it) back. Throws when storage is blocked — the caller must not reload then.
 */
export function requestFirestoreMemoryCache(): void {
  sessionStorage.setItem(FIRESTORE_MEMORY_CACHE_KEY, '1');
}

export function isFirestoreMemoryCacheRequested(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(FIRESTORE_MEMORY_CACHE_KEY) === '1';
  } catch {
    return false;
  }
}

// Detects Safari (including iOS Safari). Excludes Chrome/Chromium/CriOS/Opera which also include 'safari' in their UA.
// Cannot import from @okr/shared-util-angular — that lib already imports from @okr/shared-config (circular).
export function isSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /safari/i.test(ua) && !/OPR\/|opera|chrome|chromium|crios|firefox|fxios/i.test(ua);
}

// Detects Firefox (desktop and iOS 'fxios'). Firefox shares Safari's WebChannel/IndexedDB
// sensitivities under Enhanced Tracking Protection (strict / "block cookies and site data" /
// private mode): the streaming transport can stall and the IndexedDB persistent cache can hang
// on open, leaving Firestore's first snapshot pending forever. So Firefox gets the same
// long-polling transport as Safari and skips the persistent cache.
export function isFirefox(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /firefox|fxios/i.test(navigator.userAgent);
}

// Detects ANY browser running on iOS/iPadOS. Apple mandates the WebKit engine for every iOS
// browser — Chrome (CriOS), Edge (EdgiOS), Firefox (FxiOS), Opera (OPiOS) all render with WebKit,
// so they share Safari's exact WebChannel/IndexedDB-under-ITP sensitivities and need the SAME
// long-polling + memory-cache treatment — not just the Safari-branded browser. isSafari() excludes
// crios/etc. by design, so without this check Chrome-on-iOS silently took the persistentLocalCache +
// WebChannel auto-detect path and hung (menuItems read never resolved -> "Missing: main_<tenant>";
// session create stalled -> "Could not create model sessions/...").
export function isIos(): boolean {
  // The native iOS app counts wherever it runs. On an Apple Silicon Mac ("Designed for iPad")
  // its WKWebView reports a desktop 'Macintosh' UA with no touch points, so the UA test below
  // misses it — and the app then took the desktop-Chrome path: WebChannel auto-detect instead
  // of long polling, the browser cache choice instead of the native-portal one, and IndexedDB
  // in the auth persistence list (KRING-W). It is the same WebKit engine as on the iPhone.
  if (isNativeIosShell()) return true;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // Classic iPhone/iPod/iPad UA, plus iPadOS 13+ which masquerades as desktop 'Macintosh'
  // (distinguished from a real Mac by having touch points).
  return /iP(hone|od|ad)/i.test(ua)
    || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

/**
 * Whether this is the native iOS app (Capacitor's iOS bridge) — on an iPhone, an iPad, or an
 * Apple Silicon Mac. Reads Capacitor's global so this dependency-free lib needs no @capacitor/core.
 */
export function isNativeIosShell(): boolean {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }).Capacitor;
  return cap?.isNativePlatform?.() === true && cap.getPlatform?.() === 'ios';
}

/**
 * Probes whether window.localStorage can actually be READ.
 *
 * Chrome (desktop and Android) throws a SecurityError (DOMException code 18) on the mere
 * property access when the user has blocked site data / third-party cookies for the origin,
 * or when the page runs in an embedded context whose storage is partitioned away. Firestore's
 * persistentMultipleTabManager calls WebStorageSharedClientState.isAvailable(window) — which
 * dereferences window.localStorage without a guard — from inside its AsyncQueue, long after
 * initializeFirestore() returned. The throw therefore surfaces as an UNHANDLED rejection that
 * the try/catch around initializeFirestore() below cannot see (SCS-7N), and Firestore's queue
 * is left permanently failed. So probe up front and take the memory cache instead.
 *
 * indexedDB is checked in the same guard: the persistent cache needs it, and the settings that
 * revoke localStorage revoke it too.
 */
export function isWebStorageAvailable(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    if (!window.indexedDB) return false;
    const storage = window.localStorage;
    if (!storage) return false;
    // Reading the property can succeed while access is still denied (Firefox "block cookies"),
    // so exercise a real read/write round trip.
    const probe = '__okr_storage_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Firestore initialization.
 *
 * Transport: Safari and Firefox force long polling (WebChannel/WebSocket reliability issue on
 * Safari/iOS and on Firefox under Enhanced Tracking Protection). Other browsers use auto-detection.
 *
 * Cache: Safari and Firefox use in-memory cache; all other browsers use persistentLocalCache
 * with persistentMultipleTabManager. Both Safari (under ITP) and Firefox (under ETP/private mode)
 * can hang on the async IndexedDB open — the open never settles, so the first snapshot never
 * arrives and list views spin forever (observed live: normal Safari with persistentLocalCache
 * hangs the side-menu; the same Safari in private mode falls back to memory cache and works).
 * The async hang escapes the try/catch below (which only catches a synchronous throw), so it
 * must be avoided up front, not caught. This re-establishes the "no IndexedDB on Safari" carve-out
 * (the v12 #9056 fix addressed a different, synchronous failure — not this ITP open-hang). Both
 * lose persistence across reloads, which is acceptable. If persistent init still throws on the
 * remaining browsers (e.g. open issue #8860), fall back to in-memory cache.
 *
 * Memory GC: LRU, not the default eager collector. Eager GC dropped a query's documents the
 * moment its last listener closed (30 s after a list view was left, see FirestoreService), so a
 * view revisited offline on iOS/Safari/Firefox rendered empty. LRU keeps every document read in
 * this session (up to the SDK's 40 MB default) and serves it to a new listener while offline —
 * the "loaded once, readable offline" rule of the `offline` skill.
 *
 * Tab manager: multi-tab. Single-tab was used until 2026-08 to avoid the open multi-tab
 * leader-election edge cases (#6511, #8314, #6806), but it takes an EXCLUSIVE IndexedDB lock:
 * opening the app in a second tab failed the lock, permanently failed Firestore's AsyncQueue,
 * and every later enqueue threw the unhandled b815 assertion — Firestore dead in that tab until
 * reload (SCS-4P / SCS-4R, seen in production on the very first two-tab session). A guaranteed
 * crash beats flaky leader election, so the trade was reversed.
 *
 * That trade bought a DIFFERENT b815, not freedom from it: the multi-tab manager reads a
 * targetId out of another tab's localStorage that this tab's IndexedDB target cache does not
 * have, and the resulting null kills the queue just as permanently (SCS-4P again, still
 * unguarded in the SDK). Neither tab manager is safe, so the real protection is recovery, not
 * this choice — see registerFirestoreQueueRecovery() in @okr/shared-util-angular, which
 * reloads the tab once when the queue dies.
 *
 * Eviction: navigator.storage.persist() is requested on first init — harmless in a tab,
 * materially helps an installed iOS Home Screen PWA stay durable across WebKit storage pressure.
 */
/**
 * Which Firestore cache a start gets. Safari, Firefox and every iOS *browser* keep the memory cache
 * (the IndexedDB open can hang under ITP/ETP, see above). The native iOS portal is the exception
 * (spec 1.179, Q5): its WKWebView is not a browser under ITP, and its Firebase app is named after
 * the tenant, so a persistent cache gives each tenant its own data across the reload of a switch.
 * Blocked web storage always means memory (SCS-7N), and so does a persistent cache that already
 * failed repeatedly in this session (KRING-W, see requestFirestoreMemoryCache).
 */
export function chooseCacheMode(flags: {
  safari: boolean; firefox: boolean; ios: boolean; webStorage: boolean; nativePortal: boolean;
  memoryRequested: boolean;
}): 'persistent' | 'memory' {
  if (!flags.webStorage || flags.memoryRequested) return 'memory';
  if (flags.nativePortal) return 'persistent';
  return flags.safari || flags.firefox || flags.ios ? 'memory' : 'persistent';
}

/** Capacitor's global, read without importing @capacitor/core into this dependency-free lib. */
function isNativeShell(): boolean {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return cap?.isNativePlatform?.() === true;
}

export const FIRESTORE = new InjectionToken<Firestore>('Firebase Firestore', {
  providedIn: 'root',
  factory: () => {
    const app = activeFirebaseApp();
    const isSafariBrowser = isSafari();
    const isFirefoxBrowser = isFirefox();
    const isIosDevice = isIos();
    // Safari, Firefox, and every iOS browser (all WebKit) need long polling (WebChannel reliability issue).
    const useLongPolling = isSafariBrowser || isFirefoxBrowser || isIosDevice;

    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      navigator.storage.persist()
        .then(granted => console.log('Firestore storage.persist() granted:', granted))
        .catch(err => console.warn('Firestore storage.persist() failed:', err));
    }

    const baseOptions = {
      experimentalForceLongPolling: useLongPolling,
      experimentalAutoDetectLongPolling: !useLongPolling,
      // Cap how long the server holds a long-poll response open (SDK default: 30 s, range 5–30).
      // With the default, an intermediary that buffers the response (corporate proxy, some mobile
      // carriers, AV/TLS-inspection middleboxes) can sit on a snapshot for the full 30 s — the
      // reported "a calevent is missing, then it reappears later". Lowering it bounds that stall
      // at ~15 s at the cost of more frequent poll round trips. Only takes effect when long
      // polling is actually in use (Safari / Firefox / all iOS browsers).
      experimentalLongPollingOptions: { timeoutSeconds: 15 },
      ignoreUndefinedProperties: true,
    };

    let firestore: Firestore;
    let cacheMode: FirestoreCacheMode;
    // Safari and Firefox: skip the IndexedDB persistent cache outright. Its open is async, so a
    // hang under Safari ITP / Firefox ETP / private mode escapes the try/catch below (which only
    // catches a synchronous throw) and stalls the first snapshot forever (e.g. the side-menu
    // spinner never clears). Memory cache avoids that; offline persistence is dropped.
    // Chrome/Android with site data blocked: the multi-tab manager's localStorage read throws
    // asynchronously and kills the AsyncQueue (SCS-7N) — see isWebStorageAvailable().
    const webStorageAvailable = isWebStorageAvailable();
    const nativePortal = isIosDevice && isNativeShell() && inject(ENV, { optional: true })?.tenantMode === 'runtime';
    const cache = chooseCacheMode({
      safari: isSafariBrowser, firefox: isFirefoxBrowser, ios: isIosDevice, webStorage: webStorageAvailable, nativePortal,
      memoryRequested: isFirestoreMemoryCacheRequested(),
    });
    if (cache === 'memory') {
      firestore = initializeFirestore(app, {
        ...baseOptions,
        localCache: memoryLocalCache({ garbageCollector: memoryLruGarbageCollector() }),
      });
      cacheMode = 'memory-fallback';
    } else {
      try {
        firestore = initializeFirestore(app, {
          ...baseOptions,
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        });
        cacheMode = 'persistent-multi-tab';
      } catch (e) {
        console.warn('Firestore persistent cache init failed, falling back to memory cache:', e);
        firestore = initializeFirestore(app, {
          ...baseOptions,
          localCache: memoryLocalCache({ garbageCollector: memoryLruGarbageCollector() }),
        });
        cacheMode = 'memory-fallback';
      }
    }

    activeCacheMode = cacheMode;

    const _env = inject(ENV);
    const mockUserToken: EmulatorMockTokenOptions | undefined = undefined;

    if (_env.useEmulators) {
      connectFirestoreEmulator(firestore, 'localhost', FIRESTORE_EMULATOR_PORT, { mockUserToken });
    }

    console.log('Firestore initialized:', {
      isSafari: isSafariBrowser,
      isFirefox: isFirefoxBrowser,
      isIos: isIosDevice,
      webStorage: webStorageAvailable,
      longPolling: useLongPolling,
      cache: cacheMode,
      emulator: _env.useEmulators,
      mockUserToken: mockUserToken ? 'configured' : 'undefined',
      timestamp: new Date().toISOString(),
    });

    // Only the primary tab of a multi-tab cache holds a stream; a denial seen in another tab can
    // only be healed there (see firestore-tab-recovery.ts).
    if (cacheMode === 'persistent-multi-tab') registerFirestoreTabRecovery(firestore);

    isFirestoreInitialized = true;
    return firestore;
  },
});

/**
 * Check if Firestore is initialized.
 * @returns true if Firestore is fully initialized
 */
export function isFirestoreInitializedCheck(): boolean {
  return isFirestoreInitialized;
}